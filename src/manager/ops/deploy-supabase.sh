#!/usr/bin/env bash
# --- Supabase: project, keys, pooler, Auth [PACKAGE-HOSTED-AUTH] ------------------------------
supabase_ref() {
  supabase_api GET /projects | jq -r --arg n "$NAME" --arg org "$SUPABASE_ORG_ID" '
    map(select(.name == $n and (.organization_id == $org or .organization_slug == $org))) |
    if length == 0 then empty
    elif length == 1 and (.[0].id | test("\\A[a-z]{20}\\z")) then .[0].id
    else error("ambiguous or invalid registry project") end'
}

supabase_pooler() {
  [[ "$1" =~ ^[a-z]{20}$ ]] || die "missing registry project reference"
  supabase_api GET "/projects/$1/config/database/pooler" | jq -er '
    first.db_host | strings | select(test("\\A[a-z0-9]+(-[a-z0-9]+)*[.]pooler[.]supabase[.]com\\z"))'
}

supabase_create() {
  log "creating Supabase project $NAME in $SUPABASE_REGION (owner password → Secret Manager $NAME-db-owner)"
  local password; password="$(openssl rand -hex 32)"
  printf '%s' "$password" | secret_put "$NAME-db-owner"
  PROJECT_PASSWORD="$password" jq -nc --arg n "$NAME" --arg o "$SUPABASE_ORG_ID" --arg r "$SUPABASE_REGION" \
    '{name:$n, organization_slug:$o, region:$r, db_pass:env.PROJECT_PASSWORD, desired_instance_size:"micro"}' | supabase_api POST /projects body >/dev/null
}

supabase_wait() {
  local i status
  for i in $(seq 1 60); do
    status="$(supabase_api GET "/projects/$1" | jq -r .status)"
    [[ "$status" == ACTIVE_HEALTHY ]] && return 0
    log "Supabase status $status; waiting ($i/60)"; sleep 10
  done
  die "Supabase project $1 never became healthy"
}

supabase_auth() { # REF
  local id_var secret_var
  id_var="GITHUB_OAUTH_CLIENT_ID_$(upper "$ENV_NAME")"; secret_var="GITHUB_OAUTH_CLIENT_SECRET_$(upper "$ENV_NAME")"
  local github='{}'
  if [[ -n "${!id_var:-}" && -n "${!secret_var:-}" ]]; then
    github="$(OAUTH_SECRET="${!secret_var}" jq -nc --arg i "${!id_var}" \
      '{external_github_enabled:true, external_github_client_id:$i, external_github_secret:env.OAUTH_SECRET}')"
  else
    log "GitHub sign-in stays off: create a GitHub OAuth app with callback https://$1.supabase.co/auth/v1/callback, set $id_var/$secret_var, re-run"
  fi
  # [PACKAGE-HOSTED-AUTH]: ten-minute tokens; Supabase redirects only to the exact API callback.
  # Passkeys are the first sign-in method; the relying party is the website host.
  jq -c --arg site "https://$(host packages)" --arg rp "$(host packages)" \
    --arg cb "https://$(host packages-api)/v1/auth/github/callback" <<<"$github" \
    '{site_url:$site, uri_allow_list:$cb, jwt_exp:600, mailer_autoconfirm:false, passkey_enabled:true,
      webauthn_rp_id:$rp, webauthn_rp_origins:$site, webauthn_rp_display_name:"Osprey Packages"} + .' \
    | supabase_api PATCH "/projects/$1/config/auth" body >/dev/null
}

step_supabase() {
  local ref; ref="$(supabase_ref)" || die "cannot identify registry project"
  [[ -n "$ref" ]] || { supabase_create; ref="$(supabase_ref)"; }
  [[ -n "$ref" ]] || die "Supabase project $NAME was not created"
  supabase_wait "$ref"
  supabase_auth "$ref"
  local key pooler
  key="$(supabase_api GET "/projects/$ref/api-keys" | jq -r '([.[] | select(.type == "publishable")][0].api_key) // ([.[] | select(.name == "anon")][0].api_key)')"
  pooler="$(supabase_pooler "$ref")" || die "invalid registry pooler"
  jq -nc --arg r "$ref" --arg k "$key" --arg p "$pooler" '{ref:$r, publishable_key:$k, pooler_host:$p}' > "$WORK/supabase.json"
  log "Supabase $ref ready (pooler $pooler)"
}
