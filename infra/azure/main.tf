# Hey Y'all Watch This on Azure Container Apps: one container that serves the site, the
# signaling WebSocket and the media relay from a single origin.
#
# Rooms live in the server's memory, so the app runs exactly one replica, always on. Scaling
# out would split a room's people across replicas, and scaling to zero would end rooms that
# are only holding WebSockets open: the HTTP scaler counts new requests, not open sockets.

locals {
  tags = merge({ app = "hey-yall-watch-this" }, var.tags)
  # The app's public address is known before the app exists: its name in the environment's
  # domain. The server only accepts WebSockets from pages served there (and extra_origins).
  origin  = "https://${var.name}.${azurerm_container_app_environment.site.default_domain}"
  origins = join(",", concat([local.origin], var.extra_origins))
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
