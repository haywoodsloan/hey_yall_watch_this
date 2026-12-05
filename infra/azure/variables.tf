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
  description = "The Azure region. Pick one near the people who will share and watch."
  type        = string
  default     = "eastus2"
}

variable "image_tag" {
  description = "The tag of the site's image in the registry. Empty creates everything but the app, so the first image has somewhere to be pushed (deploy.py does both steps)."
  type        = string
  default     = ""
}

variable "cpu" {
  description = "vCPUs for the one container. The relay only copies sealed bytes, so little is needed."
  type        = number
  default     = 0.5
}

variable "memory" {
  description = "Memory for the one container. Container Apps pairs 0.5 vCPU with 1Gi."
  type        = string
  default     = "1Gi"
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
  description = "How much stream data, in GB a day, the server relays to one address that cannot connect directly. Up to three days' worth is saved up, so the default allows about five hours of 1080p60 in one sitting. Outbound data is billed per GB, so this bounds what one person can cost. 0 means no limit."
  type        = number
  default     = 5

  validation {
    condition     = var.relay_gb_per_person_day >= 0
    error_message = "Use 0 for no limit, or a positive number of GB."
  }
}

variable "relay_gb_per_day" {
  description = "How much stream data, in GB a day, the server relays to everyone together, with up to six days' worth saved up. 0, the default, means no such limit: only each person's allowance applies. Set it to bound what many addresses acting together can cost."
  type        = number
  default     = 0

  validation {
    condition     = var.relay_gb_per_day >= 0
    error_message = "Use 0 for no limit, or a positive number of GB."
  }
}

variable "log_daily_gb" {
  description = "The most log data the workspace takes in a day, in GB. The default keeps a month inside the 5 GB that is free. -1 means no limit."
  type        = number
  default     = 0.15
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
  description = "A domain name of your own for the site, such as watch.example.com. Azure checks its DNS records before taking the name, so make them first (the README says which). Empty leaves the site on its Azure address alone."
  type        = string
  default     = ""

  validation {
    condition     = var.custom_domain == "" || can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$", var.custom_domain))
    error_message = "Use the bare name in lower case, such as watch.example.com: no https:// and no path."
  }
}

variable "extra_origins" {
  description = "Other origins whose pages may use this server, such as a page hosted elsewhere (https://pages.example.com). The app's own address and custom_domain are always allowed."
  type        = list(string)
  default     = []
}

variable "blocked_addresses" {
  description = "IPv4 address ranges the ingress refuses before they reach the server, in CIDR notation (one address is 203.0.113.9/32). For an address that keeps abusing the site."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for range in var.blocked_addresses : can(cidrhost(range, 0)) && !strcontains(range, ":")])
    error_message = "Each entry must be an IPv4 range in CIDR notation, such as 203.0.113.9/32."
  }
}

variable "tags" {
  description = "Tags for every resource."
  type        = map(string)
  default     = {}
}
