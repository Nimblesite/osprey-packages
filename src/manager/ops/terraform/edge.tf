# Implements [PACKAGE-HOSTED-TOPOLOGY], [PACKAGE-HOSTED-EDGE].
# Cloudflare → Worker → Cloud Run run.app URL. No GCP load balancer: the Worker sets
# Host for Cloud Run and the API's edge-secret gate refuses direct origin hits.
locals {
  run_host = trimprefix(google_cloud_run_v2_service.api.uri, "https://")
}

resource "cloudflare_workers_script" "edge" {
  account_id         = var.cloudflare_account_id
  script_name        = local.name
  main_module        = "edge.js"
  content            = file("${path.module}/../cloudflare/edge.js")
  compatibility_date = "2025-09-01"
  bindings = [
    { type = "plain_text", name = "RUN_HOST", text = local.run_host },
    { type = "plain_text", name = "WEBSITE_ALIAS", text = local.website_alias },
    { type = "plain_text", name = "WEBSITE_ORIGIN", text = "https://${var.website_hostname}" },
    { type = "plain_text", name = "API_HOST", text = var.api_hostname },
    { type = "plain_text", name = "CONTENT_HOST", text = var.content_hostname },
    # (#245) The Worker answers with this, so the deploy can tell a stale Worker from the one on main.
    { type = "plain_text", name = "EDGE_REVISION", text = filesha256("${path.module}/../cloudflare/edge.js") },
    { type = "secret_text", name = "EDGE_SECRET", text = random_password.edge_secret.result },
    # Per-IP, per-location: 50 requests per 10 s. Namespace IDs are account-unique integers.
    { type = "ratelimit", name = "LIMITER", namespace_id = var.environment == "production" ? "7701" : "7702", simple = { limit = 50, period = 10 } },
  ]
}

# Worker-only hostnames: the proxied record never reaches an origin (100:: is discard).
resource "cloudflare_dns_record" "edge" {
  for_each = local.edge_hostnames
  zone_id  = var.cloudflare_zone_id
  name     = each.value
  type     = "AAAA"
  content  = "100::"
  proxied  = true
  ttl      = 1
}

resource "cloudflare_workers_route" "edge" {
  for_each   = local.edge_hostnames
  zone_id    = var.cloudflare_zone_id
  pattern    = "${each.value}/*"
  script     = cloudflare_workers_script.edge.script_name
  depends_on = [cloudflare_dns_record.edge]
}

# The website is GitHub Pages ([PACKAGE-HOSTED-TOPOLOGY]); its hostname stays proxied, so visitors
# reach it through Cloudflare like every other public hostname. SSL mode Full: GitHub cannot issue
# its own certificate for a proxied name.
resource "cloudflare_dns_record" "website" {
  zone_id = var.cloudflare_zone_id
  name    = var.website_hostname
  type    = "CNAME"
  content = "${lower(split("/", var.github_repository)[0])}.github.io"
  proxied = true
  ttl     = 1
}

# The whole website passes through the Worker: plain HTTP 308s to HTTPS and every answer carries HSTS (#206);
# package paths use the Pages shell with the status of their public API lookup, the rest pass straight to Pages.
resource "cloudflare_workers_route" "website_packages" {
  zone_id    = var.cloudflare_zone_id
  pattern    = "${var.website_hostname}/*"
  script     = cloudflare_workers_script.edge.script_name
  depends_on = [cloudflare_dns_record.website]
}

# Cloudflare injects its Insights beacon into proxied HTML; the website's CSP refuses third-party
# script, so every visit logged a blocked script and a failed request. Drop the injection for the
# website host instead of widening the CSP ([PACKAGE-HOSTED-EDGE]).
resource "cloudflare_ruleset" "website_config" {
  zone_id     = var.cloudflare_zone_id
  name        = "osprey-registry-website-config"
  description = "Registry website: no injected Cloudflare Insights beacon"
  kind        = "zone"
  phase       = "http_config_settings"
  rules = [{
    description       = "No Insights beacon on the registry website"
    expression        = "(http.host eq \"${var.website_hostname}\")"
    action            = "set_config"
    action_parameters = { disable_rum = true }
    enabled           = true
  }]
}

# [PACKAGE-HOSTED-EDGE] (#156) The zone's Browser Cache TTL (4 h) rewrites max-age on every edge HIT after the
# Worker has restored the API's own Cache-Control, so an approved version stayed invisible for hours. Browsers
# keep the origin's lifetime on the registry's API and content hosts only; the shared zone's other hosts keep
# their settings, and the zone had no cache-settings entrypoint for this to replace.
resource "cloudflare_ruleset" "registry_cache_settings" {
  zone_id     = var.cloudflare_zone_id
  name        = "osprey-registry-cache-settings"
  description = "Registry API and content: browsers keep the origin's Cache-Control"
  kind        = "zone"
  phase       = "http_request_cache_settings"
  rules = [{
    description       = "Respect the origin browser lifetime on the registry API and content hosts"
    expression        = "(http.host in {\"${var.api_hostname}\" \"${var.content_hostname}\"})"
    action            = "set_cache_settings"
    action_parameters = { browser_ttl = { mode = "respect_origin" } }
    enabled           = true
  }]
}
