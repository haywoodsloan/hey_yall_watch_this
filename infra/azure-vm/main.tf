# Hey Y'all Watch This on Azure: the page on a Static Web App, and one small virtual machine
# for everything that needs a server (rooms, signaling, the relay, and a TURN server, which
# needs the UDP port no managed web host gives).
#
# Terraform makes the machine and its network; deploy.py then sets the machine up and puts
# each release on it (host/setup.sh), and uploads the page.
#
# Rooms live in the server's memory, so there is exactly one machine. Do not add a scale set.

locals {
  tags = merge({ app = "hey-yall-watch-this" }, var.tags)
  # The page's addresses: Azure's own, and the owner's domain when there is one. The room
  # server only accepts WebSockets from pages served at these and at extra_origins.
  page_origin   = "https://${azurerm_static_web_app.page.default_host_name}"
  domain_origin = var.custom_domain == "" ? [] : ["https://${var.custom_domain}"]
  origins       = join(",", concat([local.page_origin], local.domain_origin, var.extra_origins))
  server_ip     = "10.70.0.4"
  # These files as they were last applied, whatever line endings the checkout gave them.
  # release.py compares it with its own checkout, since GitHub never runs Terraform.
  applied = substr(sha256(join("", [
    for file in sort(fileset(path.module, "*.tf")) :
    replace(file("${path.module}/${file}"), "\r\n", "\n")
  ])), 0, 12)
}

resource "azurerm_resource_group" "site" {
  name     = "${var.name}-vm-rg"
  location = var.location
  tags     = merge(local.tags, { terraform = local.applied })
}

# Emails the owners when this resource group's own cost passes part of `budget` in a
# calendar month. It only warns: nothing here stops spending.
resource "azurerm_consumption_budget_resource_group" "site" {
  count = var.budget > 0 ? 1 : 0

  name              = "${var.name}-monthly"
  resource_group_id = azurerm_resource_group.site.id
  amount            = var.budget
  time_grain        = "Monthly"

  # Azure wants the first day of the month a budget is made in and never lets it change, so
  # later applies leave the period as it was made.
  time_period {
    start_date = formatdate("YYYY-MM-01'T'00:00:00Z", plantimestamp())
  }
  lifecycle {
    ignore_changes = [time_period]
  }

  dynamic "notification" {
    for_each = [50, 80, 100]
    content {
      threshold      = notification.value
      operator       = "GreaterThanOrEqualTo"
      threshold_type = "Actual"
      contact_roles  = ["Owner"]
      contact_emails = var.budget_emails
    }
  }
  notification {
    threshold      = 100
    operator       = "GreaterThanOrEqualTo"
    threshold_type = "Forecasted"
    contact_roles  = ["Owner"]
    contact_emails = var.budget_emails
  }
}

# The page -------------------------------------------------------------------------------------

# The free plan: 100 GB of traffic a month and a certificate for a domain of your own. The
# page is a few hundred kilobytes and browsers keep it, so the paid plan would buy nothing.
resource "azurerm_static_web_app" "page" {
  name                = "${var.name}-page"
  resource_group_name = azurerm_resource_group.site.name
  location            = var.page_location
  sku_tier            = "Free"
  sku_size            = "Free"
  tags                = local.tags
}

# The owner's own domain name for the page. Azure proves the name is ours by a TXT record
# (dynu.py makes it), so the name can be checked, and its certificate issued, before the
# name's address is moved here.
resource "azurerm_static_web_app_custom_domain" "page" {
  count = var.custom_domain == "" ? 0 : 1

  static_web_app_id = azurerm_static_web_app.page.id
  domain_name       = var.custom_domain
  validation_type   = "dns-txt-token"
}

# The machine ----------------------------------------------------------------------------------

resource "azurerm_virtual_network" "site" {
  name                = "${var.name}-net"
  resource_group_name = azurerm_resource_group.site.name
  location            = azurerm_resource_group.site.location
  address_space       = ["10.70.0.0/24"]
  tags                = local.tags
}

resource "azurerm_subnet" "site" {
  name                 = "${var.name}-subnet"
  resource_group_name  = azurerm_resource_group.site.name
  virtual_network_name = azurerm_virtual_network.site.name
  address_prefixes     = ["10.70.0.0/28"]
}

# Azure's name for the address is <label>.<region>.cloudapp.azure.com; a random part keeps
# the label free in the region.
resource "random_string" "label" {
  length  = 6
  upper   = false
  special = false
}

resource "azurerm_public_ip" "server" {
  name                = "${var.name}-ip"
  resource_group_name = azurerm_resource_group.site.name
  location            = azurerm_resource_group.site.location
  allocation_method   = "Static"
  sku                 = "Standard"
  domain_name_label   = "${var.name}-${random_string.label.result}"
  tags                = local.tags
}

# What the internet may reach: HTTP (only for the certificate and a redirect), HTTPS, and
# the TURN server's one UDP port. Nothing else, and no SSH: the machine is managed through
# Azure's Run Command. The TURN server's relay ports stay closed because relays only ever
# talk to each other on the machine itself. Azure's own last rule denies the rest.
resource "azurerm_network_security_group" "server" {
  name                = "${var.name}-firewall"
  resource_group_name = azurerm_resource_group.site.name
  location            = azurerm_resource_group.site.location
  tags                = local.tags

  # Addresses shut out altogether, ahead of everything that lets anyone in.
  dynamic "security_rule" {
    for_each = var.blocked_addresses
    content {
      name                       = "blocked-${security_rule.key}"
      priority                   = 100 + security_rule.key
      direction                  = "Inbound"
      access                     = "Deny"
      protocol                   = "*"
      source_port_range          = "*"
      destination_port_range     = "*"
      source_address_prefix      = security_rule.value
      destination_address_prefix = "*"
    }
  }

  security_rule {
    name                       = "web"
    priority                   = 1000
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Tcp"
    source_port_range          = "*"
    destination_port_ranges    = ["80", "443"]
    source_address_prefix      = "*"
    destination_address_prefix = local.server_ip
  }

  security_rule {
    name                       = "turn"
    priority                   = 1010
    direction                  = "Inbound"
    access                     = "Allow"
    protocol                   = "Udp"
    source_port_range          = "*"
    destination_port_range     = "3478"
    source_address_prefix      = "*"
    destination_address_prefix = local.server_ip
  }
}

resource "azurerm_network_interface" "server" {
  name                = "${var.name}-nic"
  resource_group_name = azurerm_resource_group.site.name
  location            = azurerm_resource_group.site.location
  tags                = local.tags

  ip_configuration {
    name                          = "server"
    subnet_id                     = azurerm_subnet.site.id
    private_ip_address_allocation = "Static"
    private_ip_address            = local.server_ip
    public_ip_address_id          = azurerm_public_ip.server.id
  }
}

resource "azurerm_network_interface_security_group_association" "server" {
  network_interface_id      = azurerm_network_interface.server.id
  network_security_group_id = azurerm_network_security_group.server.id
}

# Azure wants a way to sign in to be named. Nobody uses this one: no SSH port is open, and
# the password is kept nowhere but Terraform's state.
resource "random_password" "admin" {
  length  = 40
  special = false
}

# No logs or metrics leave the machine: there is no monitoring agent and no diagnostic
# setting, and none should be added. The room server's own lines (counts, never people)
# stay in the machine's journal.
resource "azurerm_linux_virtual_machine" "server" {
  name                            = "${var.name}-vm"
  resource_group_name             = azurerm_resource_group.site.name
  location                        = azurerm_resource_group.site.location
  size                            = var.vm_size
  admin_username                  = "hywtadmin"
  admin_password                  = random_password.admin.result
  disable_password_authentication = false
  network_interface_ids           = [azurerm_network_interface.server.id]
  tags                            = local.tags

  os_disk {
    caching              = "ReadWrite"
    storage_account_type = "StandardSSD_LRS"
    disk_size_gb         = 30
  }

  source_image_reference {
    publisher = "Canonical"
    offer     = "ubuntu-24_04-lts"
    sku       = "server"
    version   = "latest"
  }

  depends_on = [azurerm_network_interface_security_group_association.server]
}
