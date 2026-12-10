# [PACKAGE-HOSTED-PUBLISH-FLOW] The registry's GitHub App reads bound commits. Its private key lives
# only in Cloud KMS: an import-only RS256 key that `deploy.sh STEP=forge` fills from the App's PEM.
# Empty variables keep the forge closed; the App ID and key version open it for the API and the collector.
# The App asks GitHub which installation holds each repository, so any account can install it.
variable "forge_app_id" {
  type        = string
  default     = ""
  description = "Numeric GitHub App ID. Empty keeps the forge closed."
}

variable "forge_app_slug" {
  type        = string
  default     = ""
  description = "Public slug of the App (github.com/apps/<slug>). The package editor links there to install the App or give it another repository; empty shows no link."
  validation {
    condition     = can(regex("^([a-z0-9]+(-[a-z0-9]+)*)?$", var.forge_app_slug)) && length(var.forge_app_slug) <= 34
    error_message = "forge_app_slug is a GitHub App slug: lowercase letters, digits and interior hyphens, at most 34 characters."
  }
}

variable "forge_key_version" {
  type        = string
  default     = ""
  description = "Numeric version of the imported App key in the forge KMS key."
}

resource "google_kms_crypto_key" "forge" {
  name                          = "forge"
  key_ring                      = google_kms_key_ring.registry.id
  purpose                       = "ASYMMETRIC_SIGN"
  import_only                   = true
  skip_initial_version_creation = true
  version_template {
    algorithm        = "RSA_SIGN_PKCS1_2048_SHA256"
    protection_level = "SOFTWARE"
  }
  lifecycle {
    prevent_destroy = true
  }
}

resource "google_kms_crypto_key_iam_member" "forge" {
  for_each = {
    api       = google_service_account.runtime.email
    collector = google_service_account.publication["collector"].email
  }
  crypto_key_id = google_kms_crypto_key.forge.id
  role          = "roles/cloudkms.signer"
  member        = "serviceAccount:${each.value}"
}

locals {
  forge_open = var.forge_app_id != "" && var.forge_key_version != ""
  forge_config = {
    forgeAppId   = local.forge_open ? var.forge_app_id : ""
    forgeKmsKey  = local.forge_open ? "${google_kms_crypto_key.forge.id}/cryptoKeyVersions/${var.forge_key_version}" : ""
    forgeAppSlug = local.forge_open ? var.forge_app_slug : ""
  }
}

output "forge_key" {
  value = google_kms_crypto_key.forge.id
}

# The collector freezes one waiting intent through the App, then wakes the scanner.
resource "google_secret_manager_secret" "forge" {
  secret_id = "${local.name}-forge"
  replication {
    auto {}
  }
}

resource "google_secret_manager_secret_version" "forge" {
  secret      = google_secret_manager_secret.forge.id
  secret_data = jsonencode(local.forge_config)
}

locals {
  collect_mounts = {
    forge    = { dir = "/run/registry-collector", file = "forge.json", secret = google_secret_manager_secret.forge.secret_id, version = google_secret_manager_secret_version.forge.version }
    database = { dir = "/run/registry-collector-db", file = "pg_service.conf", secret = google_secret_manager_secret.publication["collector-db"].secret_id, version = google_secret_manager_secret_version.publication_db["collector"].version }
    ca       = { dir = "/run/catalog-ca", file = "ca.pem", secret = google_secret_manager_secret.mounted["catalog-ca"].secret_id, version = google_secret_manager_secret_version.mounted["catalog-ca"].version }
  }
}

resource "google_secret_manager_secret_iam_member" "collector_forge" {
  secret_id = google_secret_manager_secret.forge.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.publication["collector"].email}"
}

resource "google_cloud_run_v2_job" "collect" {
  count               = local.forge_open && length(google_cloud_run_v2_job.scan) == 1 ? 1 : 0
  name                = "${local.name}-collect"
  location            = var.region
  deletion_protection = false
  template {
    task_count  = 1
    parallelism = 1
    template {
      service_account = google_service_account.publication["collector"].email
      # Retried at once, never left for the hourly run [PLAN-PUBLISH-ON-APPROVAL] (#153).
      max_retries = 2
      timeout     = "280s"
      containers {
        image   = var.image
        command = ["/usr/local/bin/registry-collect-once"]
        env {
          name  = "REGISTRY_OBJECT_BUCKET"
          value = google_storage_bucket.quarantine.name
        }
        env {
          name  = "REGISTRY_SCAN_RESOURCE"
          value = google_cloud_run_v2_job.scan[0].id
        }
        env {
          name  = "REGISTRY_WEBSITE_ORIGIN"
          value = "https://${var.website_hostname}"
        }
        resources {
          limits = { cpu = "1", memory = "1Gi" }
        }
        dynamic "volume_mounts" {
          for_each = local.collect_mounts
          content {
            name       = volume_mounts.key
            mount_path = volume_mounts.value.dir
          }
        }
        volume_mounts {
          name       = "quarantine"
          mount_path = "/run/registry-quarantine"
        }
      }
      dynamic "volumes" {
        for_each = local.collect_mounts
        content {
          name = volumes.key
          secret {
            secret = volumes.value.secret
            items {
              version = volumes.value.version
              path    = volumes.value.file
              mode    = 292
            }
          }
        }
      }
      volumes {
        name = "quarantine"
        gcs {
          bucket    = google_storage_bucket.quarantine.name
          read_only = true
        }
      }
    }
  }
  lifecycle {
    precondition {
      condition     = split("@", var.image)[0] == "${var.region}-docker.pkg.dev/${var.project_id}/${local.name}/api"
      error_message = "Select the registry image built for this environment."
    }
  }
  depends_on = [google_secret_manager_secret_iam_member.collector, google_secret_manager_secret_iam_member.collector_forge, google_kms_crypto_key_iam_member.forge]
}

resource "google_cloud_run_v2_job_iam_member" "api_collect" {
  count    = length(google_cloud_run_v2_job.collect)
  location = var.region
  name     = google_cloud_run_v2_job.collect[0].name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.runtime.email}"
}

# The scanner wakes the collector to recheck a staged version's source (#193).
resource "google_cloud_run_v2_job_iam_member" "scan_collect" {
  count    = length(google_cloud_run_v2_job.collect)
  location = var.region
  name     = google_cloud_run_v2_job.collect[0].name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.publication["scanner"].email}"
}

resource "google_cloud_run_v2_job_iam_member" "deploy_collector" {
  count    = length(google_cloud_run_v2_job.collect)
  location = var.region
  name     = google_cloud_run_v2_job.collect[0].name
  role     = "roles/run.developer"
  member   = "serviceAccount:${google_service_account.deploy.email}"
}

resource "google_service_account_iam_member" "deploy_collector" {
  count              = length(google_cloud_run_v2_job.collect)
  service_account_id = google_service_account.publication["collector"].name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deploy.email}"
}

# The API wakes the collector on each intent; a pending intent (absent forge account, outage, lost
# wake) is retried hourly by a dedicated trigger identity. Cloud Run bills each task at least 60 s,
# so 720 idle runs a month (about 43k vCPU-s) stay inside the free tier.
resource "google_service_account" "collector_trigger" {
  count        = length(google_cloud_run_v2_job.collect)
  account_id   = "registry-${var.environment}-trigger"
  display_name = "Start the registry collector"
  depends_on   = [google_project_service.required]
}

resource "google_cloud_run_v2_job_iam_member" "collector_trigger" {
  count    = length(google_cloud_run_v2_job.collect)
  location = var.region
  name     = google_cloud_run_v2_job.collect[0].name
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.collector_trigger[0].email}"
}

resource "google_cloud_scheduler_job" "collect" {
  count     = length(google_cloud_run_v2_job.collect)
  name      = "${local.name}-collect"
  region    = var.region
  schedule  = "0 * * * *"
  time_zone = "Etc/UTC"
  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/${google_cloud_run_v2_job.collect[0].id}:run"
    oauth_token {
      service_account_email = google_service_account.collector_trigger[0].email
    }
  }
  depends_on = [google_cloud_run_v2_job_iam_member.collector_trigger]
}
