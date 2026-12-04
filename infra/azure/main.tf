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
  tags                = local.tags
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
