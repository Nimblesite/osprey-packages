# Implements [PACKAGE-HOSTED-TOPOLOGY]. Per-environment values live in
# environments/<environment>.tfvars; nothing here is a secret.
variable "environment" {
  type = string
  validation {
    condition     = var.environment == "production"
    error_message = "Production is the only environment; a test environment is an exact Prod → Dev copy."
  }
}

variable "project_id" {
  type = string
}

variable "region" {
  type    = string
  default = "us-central1" # cheapest US region; deploy.sh REGION matches
}

variable "cloudflare_account_id" {
  type = string
}

variable "cloudflare_zone_id" {
  type = string
}

variable "api_hostname" {
  type = string
}

variable "website_hostname" {
  type = string
}

variable "content_hostname" {
  type = string
}

variable "image" {
  description = "Image digest Terraform creates the service with. CI deploys later digests; Terraform ignores them."
  type        = string
  validation {
    condition     = can(regex("^[a-z0-9.-]+/[^@]+@sha256:[a-f0-9]{64}$", var.image))
    error_message = "Deploy an audited immutable Artifact Registry image digest, never a mutable tag."
  }
}

variable "max_instances" {
  description = "Cost ceiling. Three: two instances verifying large releases still leave one for everyone else. Keep equal to roll-registry-image.sh."
  type        = number
  default     = 3
  validation {
    condition     = var.max_instances >= 1 && var.max_instances <= 3 && floor(var.max_instances) == var.max_instances
    error_message = "Use an explicit integer instance cap between one and three."
  }
}

variable "supabase_project_ref" {
  type = string
  validation {
    condition     = can(regex("^[a-z]{20}$", var.supabase_project_ref))
    error_message = "Use the 20-letter Supabase project ref from the dashboard URL."
  }
}

variable "supabase_publishable_key" {
  description = "Public by design; it grants only what RLS allows."
  type        = string
}

variable "supabase_pooler_host" {
  description = "Dashboard → Connect → Transaction pooler host, e.g. aws-1-us-east-2.pooler.supabase.com."
  type        = string
  validation {
    condition     = can(regex("^aws-[0-9]+-[a-z0-9-]+\\.pooler\\.supabase\\.com$", var.supabase_pooler_host))
    error_message = "Use the Supabase pooler hostname, not the IPv6-only direct db host."
  }
}

variable "github_repository" {
  type    = string
  default = "Nimblesite/osprey-packages"
  validation {
    condition     = can(regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", var.github_repository))
    error_message = "Use the exact GitHub owner/repository identity."
  }
}

variable "github_repository_id" {
  description = "Stable numeric repository ID, not its reusable name."
  type        = string
  default     = "1474207568"
}

variable "github_owner_id" {
  description = "Stable numeric repository owner ID."
  type        = string
  default     = "178527684"
}

locals {
  management_port  = 8081
  website_alias    = "package.${trimprefix(var.website_hostname, "packages.")}"
  public_hostnames = [var.website_hostname, var.api_hostname, var.content_hostname, local.website_alias]
  hostname_pattern = "^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$"
  name             = "osprey-registry-${var.environment}"
  edge_hostnames   = { api = var.api_hostname, content = var.content_hostname, website_alias = local.website_alias }
  supabase_origin  = "https://${var.supabase_project_ref}.supabase.co"
  required_services = toset([
    "cloudbuild.googleapis.com", "artifactregistry.googleapis.com", "run.googleapis.com", "storage.googleapis.com", "cloudkms.googleapis.com", "cloudscheduler.googleapis.com",
    "secretmanager.googleapis.com", "iam.googleapis.com", "iamcredentials.googleapis.com", "sts.googleapis.com",
    "logging.googleapis.com", "monitoring.googleapis.com", "cloudresourcemanager.googleapis.com"
  ])
}
