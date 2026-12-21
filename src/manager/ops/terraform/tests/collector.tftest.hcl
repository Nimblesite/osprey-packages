mock_provider "google" {}
mock_provider "cloudflare" {}
mock_provider "random" {}
variables {
  environment              = "production"
  project_id               = "registry-example"
  cloudflare_account_id    = "example"
  cloudflare_zone_id       = "example"
  api_hostname             = "packages-api.example.test"
  website_hostname         = "packages.example.test"
  content_hostname         = "content.example.test"
  image                    = "us-central1-docker.pkg.dev/registry-example/osprey-registry-production/api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  supabase_project_ref     = "aaaaaaaaaaaaaaaaaaaa"
  supabase_pooler_host     = "aws-1-us-east-2.pooler.supabase.com"
  supabase_publishable_key = "example"
}

run "closed" {
  command = plan
  plan_options { target = [google_cloud_scheduler_job.collect, google_monitoring_alert_policy.docs_generation_failed] }
  assert {
    condition     = length(google_cloud_scheduler_job.collect) == 0 && length(google_cloud_run_v2_job.collect) == 0 && length(google_service_account.collector_trigger) == 0 && length(google_monitoring_alert_policy.docs_generation_failed) == 0
    error_message = "Without the GitHub App and scanner the collector, its trigger, its schedule and the scanner docs alert stay absent."
  }
}

run "app_without_scanner" {
  command = plan
  plan_options { target = [google_cloud_scheduler_job.collect] }
  variables {
    forge_app_id      = "12"
    forge_key_version = "1"
  }
  assert {
    condition     = length(google_cloud_run_v2_job.collect) == 0 && length(google_cloud_scheduler_job.collect) == 0
    error_message = "The collector requires a configured scanner."
  }
}

run "open" {
  command = plan
  plan_options { target = [google_cloud_scheduler_job.collect, google_cloud_run_v2_job_iam_member.deploy_collector, google_service_account_iam_member.deploy_collector, google_storage_bucket_iam_member.quarantine, google_monitoring_alert_policy.docs_generation_failed] }
  variables {
    forge_app_id              = "12"
    forge_key_version         = "1"
    forge_app_slug            = "osprey-packages"
    scan_agent_secret_version = "2"
  }
  assert {
    condition     = local.forge_config.forgeAppSlug == "osprey-packages" && local.forge_config.forgeAppId == "12"
    error_message = "An open forge publishes the App slug the package editor links to."
  }
  assert {
    condition     = google_cloud_run_v2_job.collect[0].template[0].template[0].containers[0].command == tolist(["/usr/local/bin/registry-collect-once"])
    error_message = "The collector job runs the collector executable."
  }
  assert {
    condition     = google_cloud_scheduler_job.collect[0].schedule == "0 * * * *" && google_cloud_scheduler_job.collect[0].http_target[0].http_method == "POST"
    error_message = "A pending intent is retried hourly."
  }
  assert {
    condition     = google_cloud_run_v2_job_iam_member.collector_trigger[0].role == "roles/run.invoker" && google_cloud_run_v2_job_iam_member.deploy_collector[0].role == "roles/run.developer" && google_service_account_iam_member.deploy_collector[0].role == "roles/iam.serviceAccountUser"
    error_message = "Only the trigger may start the collector on schedule, and the deploy identity may roll it."
  }
  assert {
    condition = { for key, grant in google_storage_bucket_iam_member.quarantine : key => grant.role } == {
      "collector-create" = "roles/storage.objectCreator"
      "collector-read"   = "roles/storage.objectViewer"
      scanner            = "roles/storage.objectViewer"
    }
    error_message = "The collector creates and reads back quarantine objects through its mount; the scanner only reads. No identity may delete or replace one."
  }
  assert {
    condition     = length(google_monitoring_alert_policy.docs_generation_failed) == 1 && strcontains(google_monitoring_alert_policy.docs_generation_failed[0].conditions[0].condition_matched_log[0].filter, "^docs: failed ") && strcontains(google_monitoring_alert_policy.docs_generation_failed[0].conditions[0].condition_matched_log[0].filter, google_cloud_run_v2_job.scan[0].name)
    error_message = "The scanner docs-failure alert must match '^docs: failed ' logs from the Cloud Run scan job [PACKAGE-HOSTED-API-DOCS] (#161)."
  }
}

run "edge_content_host_binding" {
  command = plan
  plan_options { target = [cloudflare_workers_script.edge] }
  assert {
    condition = contains(
      [for b in cloudflare_workers_script.edge.bindings : "${b.name}=${coalesce(b.text, "")}" if b.type == "plain_text"],
      "CONTENT_HOST=content.example.test",
    )
    error_message = "The edge Worker must bind CONTENT_HOST so it can strip Cookie on the content host (#162)."
  }
}

run "app_slug_rejected" {
  command = plan
  plan_options { target = [google_cloud_scheduler_job.collect] }
  variables {
    forge_app_slug = "Osprey Packages"
  }
  expect_failures = [var.forge_app_slug]
}

run "edge_browser_lifetime" {
  command = plan
  plan_options { target = [cloudflare_ruleset.registry_cache_settings] }
  variables {
    cloudflare_zone_id = "0123456789abcdef0123456789abcdef"
  }
  assert {
    condition     = cloudflare_ruleset.registry_cache_settings.phase == "http_request_cache_settings" && cloudflare_ruleset.registry_cache_settings.kind == "zone"
    error_message = "#156: the browser lifetime is a zone cache-settings rule."
  }
  assert {
    condition     = cloudflare_ruleset.registry_cache_settings.rules[0].expression == "(http.host in {\"packages-api.example.test\" \"content.example.test\"})"
    error_message = "#156: only the registry API and content hosts respect the origin's browser lifetime; the website and the shared zone are untouched."
  }
  assert {
    condition     = cloudflare_ruleset.registry_cache_settings.rules[0].action == "set_cache_settings" && cloudflare_ruleset.registry_cache_settings.rules[0].action_parameters.browser_ttl.mode == "respect_origin" && length(cloudflare_ruleset.registry_cache_settings.rules) == 1
    error_message = "#156: one rule, and it only makes browsers keep the origin's Cache-Control."
  }
}

run "api_uptime_monitoring" {
  command = apply
  plan_options { target = [google_monitoring_uptime_check_config.api_health, google_monitoring_alert_policy.api_uptime] }
  assert {
    condition     = google_monitoring_uptime_check_config.api_health.http_check[0].path == "/v1/health" && google_monitoring_uptime_check_config.api_health.http_check[0].use_ssl == true && google_monitoring_uptime_check_config.api_health.http_check[0].validate_ssl == true && google_monitoring_uptime_check_config.api_health.monitored_resource[0].labels.host == "packages-api.example.test"
    error_message = "#251: uptime check must probe HTTPS /v1/health on the API hostname."
  }
  assert {
    condition     = strcontains(google_monitoring_alert_policy.api_uptime.conditions[0].condition_threshold[0].filter, "monitoring.googleapis.com/uptime_check/check_passed") && strcontains(google_monitoring_alert_policy.api_uptime.conditions[0].condition_threshold[0].filter, google_monitoring_uptime_check_config.api_health.uptime_check_id) && google_monitoring_alert_policy.api_uptime.conditions[0].condition_threshold[0].duration == "180s"
    error_message = "#251: uptime alert policy must trigger on failed API health uptime checks."
  }
}
