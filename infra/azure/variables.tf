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

variable "relay_full_quality" {
  description = "Whether the server relays a screen at its full quality to people who cannot connect directly. False relays only the small picture (up to 960x540 at 30 frames a second), which uses about a fifth of the data."
  type        = bool
  default     = false
}

variable "relay_daily_gb" {
  description = "The most data the server relays in one UTC day, in GB. Past it, people who cannot connect directly wait until the next day. Outbound data is billed per GB, so this bounds what a busy day can cost. 0 means no limit."
  type        = number
  default     = 5

  validation {
    condition     = var.relay_daily_gb >= 0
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

variable "extra_origins" {
  description = "Other origins whose pages may use this server, such as a custom domain (https://watch.example.com). The app's own address is always allowed."
  type        = list(string)
  default     = []
}

variable "tags" {
  description = "Tags for every resource."
  type        = map(string)
  default     = {}
}
