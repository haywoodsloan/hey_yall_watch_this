# Hey Y'all Watch This on Azure Container Apps: one container that serves the site, the
# signaling WebSocket and the media relay from a single origin.
#
# Rooms live in the server's memory, so the app runs exactly one replica, always on. Scaling
# out would split a room's people across replicas, and scaling to zero would end rooms that
# are only holding WebSockets open: the HTTP scaler counts new requests, not open sockets.

locals {
  tags = merge({ app = "hey-yall-watch-this" }, var.tags)
  # The app's public address is known before the app exists: its name in the environment's
  # domain. The server only accepts WebSockets from pages served there, on the owner's own
  # domain if there is one, and from extra_origins.
  origin        = "https://${var.name}.${azurerm_container_app_environment.site.default_domain}"
  domain_origin = var.custom_domain == "" ? [] : ["https://${var.custom_domain}"]
  origins       = join(",", concat([local.origin], local.domain_origin, var.extra_origins))
  # The domain is added to the app, so it waits for the app's image like the app does.
  domain_count = var.custom_domain != "" && var.image_tag != "" ? 1 : 0
}

resource "azurerm_resource_group" "site" {
  name     = "${var.name}-rg"
  location = var.location
  tags     = local.tags
}

resource "azurerm_log_analytics_workspace" "site" {
  name                = "${var.name}-logs"
  location            = azurerm_resource_group.site.location
  resource_group_name = azurerm_resource_group.site.name
  sku                 = "PerGB2018"
  retention_in_days   = 30
  # Past this the day's later logs are dropped, which keeps logging inside the free 5 GB.
  daily_quota_gb = var.log_daily_gb
  tags           = local.tags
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

# Registry names are global and take no dashes, so a random suffix keeps this one unique.
resource "random_string" "registry" {
  length  = 8
  upper   = false
  special = false
}

resource "azurerm_container_registry" "site" {
  name                = "${replace(var.name, "-", "")}${random_string.registry.result}"
  location            = azurerm_resource_group.site.location
  resource_group_name = azurerm_resource_group.site.name
  sku                 = "Basic"
  admin_enabled       = false
  tags                = local.tags
}

# The app pulls its image with this identity instead of a registry password.
resource "azurerm_user_assigned_identity" "pull" {
  name                = "${var.name}-pull"
  location            = azurerm_resource_group.site.location
  resource_group_name = azurerm_resource_group.site.name
  tags                = local.tags
}

resource "azurerm_role_assignment" "pull" {
  scope                = azurerm_container_registry.site.id
  role_definition_name = "AcrPull"
  principal_id         = azurerm_user_assigned_identity.pull.principal_id
}

# The environment sends the workspace only what the server prints and the platform's own
# notices. Container Apps can also log every request with its visitor's address
# (ContainerAppHTTPLogs), but only through a diagnostic setting, and none is made here:
# the site keeps no record of who visited. Do not add one.
resource "azurerm_container_app_environment" "site" {
  name                       = "${var.name}-env"
  location                   = azurerm_resource_group.site.location
  resource_group_name        = azurerm_resource_group.site.name
  log_analytics_workspace_id = azurerm_log_analytics_workspace.site.id
  tags                       = local.tags

  # Azure gives a new environment this profile whether or not it is asked for. Naming it
  # here and on the app keeps Terraform from undoing and redoing it on every apply.
  workload_profile {
    name                  = "Consumption"
    workload_profile_type = "Consumption"
  }
}

resource "azurerm_container_app" "site" {
  count = var.image_tag == "" ? 0 : 1

  name                         = var.name
  container_app_environment_id = azurerm_container_app_environment.site.id
  resource_group_name          = azurerm_resource_group.site.name
  revision_mode                = "Single"
  workload_profile_name        = "Consumption"
  tags                         = local.tags

  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.pull.id]
  }

  registry {
    server   = azurerm_container_registry.site.login_server
    identity = azurerm_user_assigned_identity.pull.id
  }

  ingress {
    external_enabled           = true
    target_port                = 8080
    transport                  = "auto"
    allow_insecure_connections = false

    traffic_weight {
      latest_revision = true
      percentage      = 100
    }

    # Azure takes rules of one kind only, so these being Deny leaves everyone else let in.
    dynamic "ip_security_restriction" {
      for_each = var.blocked_addresses
      content {
        name             = "blocked-${ip_security_restriction.key}"
        action           = "Deny"
        ip_address_range = ip_security_restriction.value
      }
    }
  }

  template {
    min_replicas = 1
    max_replicas = 1

    container {
      name   = "site"
      image  = "${azurerm_container_registry.site.login_server}/${var.name}:${var.image_tag}"
      cpu    = var.cpu
      memory = var.memory

      env {
        name  = "HYWT_PORT"
        value = "8080"
      }
      env {
        name  = "HYWT_ALLOWED_ORIGINS"
        value = local.origins
      }
      env {
        name  = "HYWT_MAX_ROOMS"
        value = tostring(var.max_rooms)
      }
      env {
        name  = "HYWT_MAX_MEMBERS"
        value = tostring(var.max_members)
      }
      # Container Apps' ingress is the one proxy in front of the server. It appends each
      # visitor's address to X-Forwarded-For, which is how the server tells visitors apart
      # for its limits. Without this every visitor would share one allowance.
      env {
        name  = "HYWT_PROXY_HOPS"
        value = "1"
      }
      # Relayed data is the cost that grows with use, so each visitor has a daily allowance.
      env {
        name  = "HYWT_RELAY_PERSON_MB_PER_DAY"
        value = tostring(floor(var.relay_gb_per_person_day * 1000))
      }
      env {
        name  = "HYWT_RELAY_SERVER_MB_PER_DAY"
        value = tostring(floor(var.relay_gb_per_day * 1000))
      }

      startup_probe {
        transport               = "HTTP"
        port                    = 8080
        path                    = "/healthz"
        interval_seconds        = 2
        failure_count_threshold = 15
      }
      liveness_probe {
        transport               = "HTTP"
        port                    = 8080
        path                    = "/healthz"
        interval_seconds        = 30
        failure_count_threshold = 3
      }
    }
  }

  depends_on = [azurerm_role_assignment.pull]
}

# The owner's own domain name for the site, when `custom_domain` names one. Azure wants three
# steps in this order: the name is added to the app (Azure looks up its DNS records first),
# a certificate is issued for it, and the certificate is bound to the name.
resource "azurerm_container_app_custom_domain" "site" {
  count = local.domain_count

  name             = var.custom_domain
  container_app_id = azurerm_container_app.site[0].id

  # The name starts with no certificate and the binding below gives it one. Without this the
  # next apply would see that as a change and take the name off the app to add it again.
  lifecycle {
    ignore_changes = [certificate_binding_type, container_app_environment_certificate_id]
  }
}

# Free, and Azure renews it for as long as the name's records still point here. Azure proves
# the name is ours by asking it for a file over HTTP, which the name's A record makes work.
resource "azurerm_container_app_environment_managed_certificate" "site" {
  count = local.domain_count

  name                         = replace(var.custom_domain, ".", "-")
  container_app_environment_id = azurerm_container_app_environment.site.id
  subject_name                 = var.custom_domain
  domain_control_validation    = "HTTP"
  tags                         = local.tags

  # Azure only issues a certificate for a name an app already has.
  depends_on = [azurerm_container_app_custom_domain.site]
}

# The provider has no way to bind a certificate that could only be made after the name was
# added, so the Azure CLI does it (deploy.py needs the CLI anyway).
resource "terraform_data" "domain_binding" {
  count = local.domain_count

  triggers_replace = [
    azurerm_container_app_custom_domain.site[0].id,
    azurerm_container_app_environment_managed_certificate.site[0].id,
  ]

  # The removal below may only read this resource's own values, so everything is kept here.
  input = {
    domain       = var.custom_domain
    app          = azurerm_container_app.site[0].name
    group        = azurerm_resource_group.site.name
    environment  = azurerm_container_app_environment.site.name
    certificate  = azurerm_container_app_environment_managed_certificate.site[0].id
    subscription = split("/", azurerm_resource_group.site.id)[2]
  }

  provisioner "local-exec" {
    command = join(" ", [
      "az containerapp hostname bind --hostname ${self.input.domain}",
      "--name ${self.input.app} --resource-group ${self.input.group}",
      "--environment ${self.input.environment} --certificate ${self.input.certificate}",
      "--subscription ${self.input.subscription} --output none",
    ])
  }

  # Azure refuses to delete a certificate that is still bound, and Terraform removes the
  # certificate before the name. So unbind first: the CLI can only do that by taking the
  # name off the app and adding it back bare. If this fails, removing the certificate says so.
  provisioner "local-exec" {
    when       = destroy
    on_failure = continue
    command = join(" ", [
      "az containerapp hostname delete --hostname ${self.input.domain}",
      "--name ${self.input.app} --resource-group ${self.input.group}",
      "--subscription ${self.input.subscription} --yes --output none",
      "&&",
      "az containerapp hostname add --hostname ${self.input.domain}",
      "--name ${self.input.app} --resource-group ${self.input.group}",
      "--subscription ${self.input.subscription} --output none",
    ])
  }
}
