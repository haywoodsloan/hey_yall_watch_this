output "url" {
  description = "Where the page is served: the owner's own domain when there is one."
  value       = var.custom_domain == "" ? local.page_origin : "https://${var.custom_domain}"
}

output "page_host" {
  description = "The Static Web App's own address."
  value       = azurerm_static_web_app.page.default_host_name
}

output "page_id" {
  description = "The Static Web App's resource id."
  value       = azurerm_static_web_app.page.id
}

output "page_token" {
  description = "What lets deploy.py upload the page."
  value       = azurerm_static_web_app.page.api_key
  sensitive   = true
}

output "domain_token" {
  description = "What the custom domain's TXT record holds, which shows Azure the name is yours."
  value       = one(azurerm_static_web_app_custom_domain.page[*].validation_token)
  sensitive   = true
}

output "server_host" {
  description = "The machine's name: where the page finds the room server and the TURN server."
  value       = azurerm_public_ip.server.fqdn
}

output "server_ip" {
  description = "The machine's public address."
  value       = azurerm_public_ip.server.ip_address
}

output "resource_group" {
  description = "The resource group holding everything. Deleting it removes the site."
  value       = azurerm_resource_group.site.name
}

output "vm" {
  description = "The machine's name."
  value       = azurerm_linux_virtual_machine.server.name
}

output "host_settings" {
  description = "What deploy.py tells the machine's setup script."
  value = {
    HYWT_HOST                    = azurerm_public_ip.server.fqdn
    HYWT_PUBLIC_IP               = azurerm_public_ip.server.ip_address
    HYWT_PRIVATE_IP              = local.server_ip
    HYWT_ORIGINS                 = local.origins
    HYWT_MAX_ROOMS               = tostring(var.max_rooms)
    HYWT_MAX_MEMBERS             = tostring(var.max_members)
    HYWT_RELAY_PERSON_MB_PER_DAY = tostring(floor(var.relay_gb_per_person_day * 1000))
    HYWT_RELAY_SERVER_MB_PER_DAY = tostring(floor(var.relay_gb_per_day * 1000))
    HYWT_TURN_MB                 = tostring(floor(var.relay_gb_per_person_day * 3000))
    HYWT_TURN_DAYS               = "3"
  }
}

output "github_client_id" {
  description = "The AZURE_CLIENT_ID secret of the GitHub repository."
  value       = one(azurerm_user_assigned_identity.github[*].client_id)
}

output "github_tenant_id" {
  description = "The AZURE_TENANT_ID secret of the GitHub repository."
  value       = one(azurerm_user_assigned_identity.github[*].tenant_id)
}
