# GitHub's way into Azure, for the releases it puts on the site by itself (release.py, run by
# .github/workflows/deploy.yml). Nothing here is made unless github_repository is set.
#
# There is no password to keep or to leak: GitHub vouches for each run, and Azure believes it
# only for a run of that repository's main branch. A pull request, a fork, and any other
# branch are turned away.

resource "azurerm_user_assigned_identity" "github" {
  count = var.github_repository == "" ? 0 : 1

  name                = "${var.name}-github"
  resource_group_name = azurerm_resource_group.site.name
  location            = azurerm_resource_group.site.location
  tags                = local.tags
}

resource "azurerm_federated_identity_credential" "github" {
  count = var.github_repository == "" ? 0 : 1

  name                      = "main"
  user_assigned_identity_id = azurerm_user_assigned_identity.github[0].id
  audience                  = ["api://AzureADTokenExchange"]
  issuer                    = "https://token.actions.githubusercontent.com"
  subject                   = "repo:${var.github_repository}:ref:refs/heads/main"
}

# What a release needs and nothing more. It cannot make, resize, or delete anything. Running a
# command on the machine is running it as root, so whoever can change main decides what the
# machine runs.
resource "azurerm_role_definition" "release" {
  count = var.github_repository == "" ? 0 : 1

  name        = "${var.name}-release"
  description = "Puts a release of Hey Y'all Watch This on its machine and its page."
  scope       = azurerm_resource_group.site.id

  permissions {
    actions = [
      "Microsoft.Resources/subscriptions/resourceGroups/read",
      "Microsoft.Compute/virtualMachines/read",
      "Microsoft.Compute/virtualMachines/runCommand/action",
      "Microsoft.Network/publicIPAddresses/read",
      "Microsoft.Web/staticSites/read",
      "Microsoft.Web/staticSites/listSecrets/action",
    ]
  }
}

resource "azurerm_role_assignment" "github" {
  count = var.github_repository == "" ? 0 : 1

  scope              = azurerm_resource_group.site.id
  role_definition_id = azurerm_role_definition.release[0].role_definition_resource_id
  principal_id       = azurerm_user_assigned_identity.github[0].principal_id
  principal_type     = "ServicePrincipal"
}
