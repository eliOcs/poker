variable "aws_region" {
  type    = string
  default = "eu-central-1"
}
variable "aws_profile" {
  type    = string
  default = "personal"
}
variable "instance_enabled" {
  type    = bool
  default = true
}
variable "instance_type" {
  type    = string
  default = "g6e.4xlarge"
  validation {
    condition     = can(regex("^g(5|6|6e)\\.(2|4|8|12)xlarge$", var.instance_type))
    error_message = "instance_type must be a supported NVIDIA GPU size (g5/g6/g6e 2xlarge..12xlarge)."
  }
}
variable "use_spot" {
  type    = bool
  default = true
}
variable "spot_max_price" {
  type    = string
  default = null
  validation {
    condition     = var.spot_max_price == null || can(regex("^[0-9]+(\\.[0-9]+)?$", var.spot_max_price))
    error_message = "spot_max_price must be null or a positive decimal string."
  }
}
variable "availability_zone" {
  type    = string
  default = null
}

variable "monthly_budget_usd" {
  type    = number
  default = 50
  validation {
    condition     = var.monthly_budget_usd > 0
    error_message = "monthly_budget_usd must be positive."
  }
}
variable "budget_notification_email" {
  type      = string
  sensitive = true
  validation {
    condition     = can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", var.budget_notification_email))
    error_message = "budget_notification_email must be a valid email address."
  }
}
variable "max_runtime_hours" {
  type    = number
  default = 14
  validation {
    condition     = var.max_runtime_hours >= 1 && var.max_runtime_hours <= 48 && floor(var.max_runtime_hours) == var.max_runtime_hours
    error_message = "max_runtime_hours must be an integer between 1 and 48."
  }
}
variable "root_volume_gb" {
  type    = number
  default = 100
  validation {
    condition     = var.root_volume_gb >= 80
    error_message = "root_volume_gb must be at least 80 GiB."
  }
}
variable "ssh_key_name" {
  type    = string
  default = null
}
variable "allowed_ssh_cidrs" {
  type    = list(string)
  default = []
}
variable "allow_bucket_destroy" {
  type    = bool
  default = false
}
variable "run_id" {
  type    = string
  default = ""
  validation {
    condition     = can(regex("^([A-Za-z0-9][A-Za-z0-9._-]*)?$", var.run_id))
    error_message = "run_id must be empty or start with an alphanumeric character and contain only letters, digits, dots, underscores, and hyphens."
  }
}
variable "save_state_every" {
  type    = number
  default = 25
  validation {
    condition     = var.save_state_every >= 1 && floor(var.save_state_every) == var.save_state_every
    error_message = "save_state_every must be a positive integer."
  }
}
variable "auto_terminate" {
  type    = bool
  default = true
}
