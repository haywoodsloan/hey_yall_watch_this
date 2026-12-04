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
