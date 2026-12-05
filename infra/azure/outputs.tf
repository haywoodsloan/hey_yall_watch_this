output "url" {
  description = "Where the site is served: the owner's own domain when there is one."
  value       = var.custom_domain == "" ? local.origin : "https://${var.custom_domain}"
}

output "ingress_ip" {
  description = "The address every name for the site resolves to: what a custom domain's A record holds."
  value       = azurerm_container_app_environment.site.static_ip_address
}

output "domain_verification_id" {
  description = "What the TXT record asuid.<custom domain> holds, which shows Azure the name is yours."
  value       = azurerm_container_app_environment.site.custom_domain_verification_id
}

output "registry" {
  description = "The registry's name, for `az acr build`."
  value       = azurerm_container_registry.site.name
}

output "image_repository" {
  description = "The repository the app's image is pushed to."
  value       = var.name
}

output "resource_group" {
  description = "The resource group holding everything. Deleting it removes the site."
  value       = azurerm_resource_group.site.name
}

output "app" {
  description = "The container app's name."
  value       = var.name
}
