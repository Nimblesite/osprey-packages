# Implements [PACKAGE-HOSTED-RELEASE]. Provider federation is restricted to the
# stable repository/owner IDs and the GitHub environment approval boundary.
resource "google_iam_workload_identity_pool" "github" {
  workload_identity_pool_id = "registry-${var.environment}"
  display_name              = "Registry ${var.environment} deploys"
  depends_on                = [google_project_service.required]
}

# GitHub's immutable OIDC subject pins the owner and repository IDs alongside their names.
locals {
  github_subject = "repo:${replace(var.github_repository, "/", "@${var.github_owner_id}/")}@${var.github_repository_id}:environment:registry-${var.environment}"
}

resource "google_iam_workload_identity_pool_provider" "github" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github"
  attribute_mapping = {
    "google.subject"                = "assertion.sub"
    "attribute.repository_id"       = "assertion.repository_id"
    "attribute.repository_owner_id" = "assertion.repository_owner_id"
  }
  attribute_condition = "assertion.repository_id == '${var.github_repository_id}' && assertion.repository_owner_id == '${var.github_owner_id}' && assertion.repository == '${var.github_repository}' && assertion.sub == '${local.github_subject}'${var.environment == "production" ? " && assertion.ref == 'refs/heads/main'" : ""}"
  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account_iam_member" "federated_deploy" {
  service_account_id = google_service_account.deploy.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository_id/${var.github_repository_id}"
}

resource "google_cloud_run_v2_service_iam_member" "deploy" {
  project  = var.project_id
  location = var.region
  name     = google_cloud_run_v2_service.api.name
  role     = "roles/run.developer"
  member   = "serviceAccount:${google_service_account.deploy.email}"
}

resource "google_service_account_iam_member" "deploy_runtime" {
  service_account_id = google_service_account.runtime.name
  role               = "roles/iam.serviceAccountUser"
  member             = "serviceAccount:${google_service_account.deploy.email}"
}

resource "google_artifact_registry_repository_iam_member" "deploy" {
  location   = var.region
  repository = google_artifact_registry_repository.registry.name
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.deploy.email}"
}

resource "google_service_account" "deploy" {
  account_id   = "registry-${var.environment}-deploy"
  display_name = "Registry exact-SHA deployment identity"
  depends_on   = [google_project_service.required]
}

# Consumed by scripts/deploy (GitHub environment variables, database logins).
output "run_host" {
  value = local.run_host
}

output "database_logins" {
  value     = { for service, role in local.database_logins : role => random_password.database[service].result }
  sensitive = true
}

# Discover optional workers before rolling the listener. Updates remain scoped to individual jobs.
resource "google_project_iam_custom_role" "list_workers" {
  project     = var.project_id
  role_id     = "registryListWorkers"
  title       = "List registry worker jobs"
  permissions = ["run.jobs.list"]
}

resource "google_project_iam_member" "list_workers" {
  project = var.project_id
  role    = google_project_iam_custom_role.list_workers.name
  member  = "serviceAccount:${google_service_account.deploy.email}"
}
