output "url" {
  description = "Where the site is served."
  value       = local.origin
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
