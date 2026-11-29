# [PACKAGE-HOSTED-RELEASE] The application image and the privileged database migration build under separate identities.
locals {
  builders = {
    image   = { bucket = "${var.project_id}-registry-image-source", display = "Registry API image build" }
    migrate = { bucket = "${var.project_id}-registry-migrations", display = "Registry database migration" }
  }
}

resource "google_service_account" "build" {
  for_each     = local.builders
  account_id   = "registry-${var.environment}-${each.key}"
  display_name = each.value.display
  depends_on   = [google_project_service.required]
}

resource "google_storage_bucket" "build_source" {
  for_each                    = local.builders
  name                        = each.value.bucket
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  depends_on                  = [google_project_service.required]
  lifecycle_rule {
    action {
      type = "Delete"
    }
    condition {
      age = 1
    }
  }
}

resource "google_storage_bucket_iam_member" "build_source" {
  for_each = local.builders
  bucket   = google_storage_bucket.build_source[each.key].name
  role     = "roles/storage.objectViewer"
  member   = "serviceAccount:${google_service_account.build[each.key].email}"
}

resource "google_project_iam_member" "build_logs" {
  for_each = local.builders
  project  = var.project_id
  role     = "roles/logging.logWriter"
  member   = "serviceAccount:${google_service_account.build[each.key].email}"
}

resource "google_secret_manager_secret_iam_member" "migration_owner" {
  secret_id = "${local.name}-db-owner"
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.build["migrate"].email}"
}

output "migration_build" {
  value = { account = google_service_account.build["migrate"].name, bucket = google_storage_bucket.build_source["migrate"].name }
}

resource "google_artifact_registry_repository_iam_member" "image_build" {
  location   = var.region
  repository = google_artifact_registry_repository.registry.name
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.build["image"].email}"
}

resource "google_artifact_registry_repository_iam_member" "migration_reader" {
  location   = var.region
  repository = google_artifact_registry_repository.registry.name
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.build["migrate"].email}"
}

output "image_build" {
  value = { account = google_service_account.build["image"].name, bucket = google_storage_bucket.build_source["image"].name }
}

moved {
  from = google_service_account.migration
  to   = google_service_account.build["migrate"]
}

moved {
  from = google_storage_bucket.migration_source
  to   = google_storage_bucket.build_source["migrate"]
}

moved {
  from = google_storage_bucket_iam_member.migration_source
  to   = google_storage_bucket_iam_member.build_source["migrate"]
}

moved {
  from = google_project_iam_member.migration_logs
  to   = google_project_iam_member.build_logs["migrate"]
}

# Every merge to main migrates: the deploy identity submits the migration build as the migration
# identity and reads only the owner secret's version number, never its value.
resource "google_project_iam_member" "deploy_builds" {
  project = var.project_id
  role    = "roles/cloudbuild.builds.editor"
  member  = "serviceAccount:${google_service_account.deploy.email}"
}

resource "google_service_account_iam_member" "deploy_migrate" {
  service_account_id = google_service_account.build["migrate"].name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deploy.email}"
}

resource "google_storage_bucket_iam_member" "deploy_migration_source" {
  for_each = toset(["roles/storage.objectAdmin", "roles/storage.legacyBucketReader"])
  bucket   = google_storage_bucket.build_source["migrate"].name
  role     = each.key
  member   = "serviceAccount:${google_service_account.deploy.email}"
}

resource "google_secret_manager_secret_iam_member" "deploy_owner_version" {
  secret_id = "${local.name}-db-owner"
  role      = "roles/secretmanager.viewer"
  member    = "serviceAccount:${google_service_account.deploy.email}"
}
