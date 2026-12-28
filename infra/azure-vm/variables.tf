variable "subscription_id" {
  description = "The Azure subscription to deploy into. Leave null to use ARM_SUBSCRIPTION_ID."
  type        = string
  default     = null
}

variable "name" {
  description = "A short name for the site's resources: lower-case letters, digits and dashes."
  type        = string
  default     = "hywt"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,22}[a-z0-9]$", var.name))
    error_message = "Use 3 to 24 lower-case letters, digits and dashes, starting with a letter."
  }
}

variable "location" {
  description = "The Azure region of the machine. Pick one near the people who will share and watch."
  type        = string
  default     = "eastus2"
}

variable "page_location" {
  description = "The region the Static Web App is managed from: one of westus2, centralus, eastus2, westeurope, eastasia."
  type        = string
  default     = "eastus2"
}

variable "vm_size" {
  description = "The machine's size. The default is a burstable 2 vCPU with 4 GiB; the server and the TURN server use a small part of it, so Standard_B2ats_v2 (1 GiB) also runs them. Changing it restarts the machine, which ends open rooms."
  type        = string
  default     = "Standard_B2als_v2"
}

variable "max_rooms" {
  description = "How many rooms the server holds at once."
  type        = number
  default     = 64
}

variable "max_members" {
  description = "How many people one room holds."
  type        = number
  default     = 16
}

variable "relay_gb_per_person_day" {
  description = "How much stream data, in GB a day, reaches one address through this machine when it cannot connect directly. It sets two allowances of the same size: the TURN server's (three days' worth in any three days, held by the machine's firewall) and the room server's own relay's (three days' worth saved up). Outbound data is billed per GB, so this bounds what one person can cost. 0 means no limit."
  type        = number
  default     = 5

  validation {
    condition     = var.relay_gb_per_person_day >= 0
    error_message = "Use 0 for no limit, or a positive number of GB."
  }
}

variable "relay_gb_per_day" {
  description = "How much stream data, in GB a day, the room server's own relay sends everyone together, with up to six days' worth saved up. 0, the default, means no such limit."
  type        = number
  default     = 0

  validation {
    condition     = var.relay_gb_per_day >= 0
    error_message = "Use 0 for no limit, or a positive number of GB."
  }
}

variable "budget" {
  description = "A monthly amount, in the subscription's currency, for this site's resource group. Its owners get an email at 50, 80 and 100 percent, and when the month is forecast to pass it. It only warns. 0 leaves the alert out."
  type        = number
  default     = 50

  validation {
    condition     = var.budget >= 0
    error_message = "Use 0 for no alert, or a positive amount."
  }
}

variable "budget_emails" {
  description = "Other addresses to email with the budget's alerts, besides the resource group's owners. Set them in a terraform.tfvars file, which git ignores."
  type        = list(string)
  default     = []
}

variable "custom_domain" {
  description = "A domain name of your own for the page, such as watch.example.com. Empty leaves the page on its Azure address alone. The README says which DNS records it needs."
  type        = string
  default     = ""

  validation {
    condition     = var.custom_domain == "" || can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$", var.custom_domain))
    error_message = "Use the bare name in lower case, such as watch.example.com: no https:// and no path."
  }
}

variable "extra_origins" {
  description = "Other origins whose pages may use this server (https://pages.example.com). The Static Web App's address and custom_domain are always allowed."
  type        = list(string)
  default     = []
}

variable "blocked_addresses" {
  description = "IPv4 address ranges the machine's firewall refuses outright, in CIDR notation (one address is 203.0.113.9/32). For an address that keeps abusing the site. At most 800."
  type        = list(string)
  default     = []

  validation {
    condition     = length(var.blocked_addresses) <= 800 && alltrue([for range in var.blocked_addresses : can(cidrhost(range, 0)) && !strcontains(range, ":")])
    error_message = "Each entry must be an IPv4 range in CIDR notation, such as 203.0.113.9/32."
  }
}

variable "github_repository" {
  description = "The GitHub repository whose main branch may put releases on the site, as GitHub names it to Azure: owner@owner-id/name@repository-id (owner/name for a repository made before July 15, 2026). Empty gives GitHub no access."
  type        = string
  default     = ""

  validation {
    condition     = var.github_repository == "" || can(regex("^[A-Za-z0-9-]+(@[0-9]+)?/[A-Za-z0-9._-]+(@[0-9]+)?$", var.github_repository))
    error_message = "Use owner@owner-id/name@repository-id, or owner/name for an older repository."
  }
}

variable "tags" {
  description = "Tags for every resource."
  type        = map(string)
  default     = {}
}
