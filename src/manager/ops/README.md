# Registry operations

Deploy from a clean `main` only: `make deploy STEP=release` applies the infrastructure and the private registry migration, deploys the API and website, and checks production (production is the only environment). Before the first run the owner sets the monthly budget and creates the GitHub OAuth app (homepage: the website; callback: `https://<supabase-ref>.supabase.co/auth/v1/callback`), with its ID and secret in `deploy.env`. Cloudflare stays on the free plan. Setting up the core `@osprey` account: [docs/DEPLOY.md](../../../docs/DEPLOY.md). This file says what the pieces are. Shape: Cloudflare → Cloud Run → Supabase ([Registry Deployment and Ownership](../../../docs/specs/ecosystem/PackageRegistryDeploymentAndOwnership.md) `[PACKAGE-HOSTED-TOPOLOGY]`).

```mermaid
flowchart LR
    Browser --> Pages["GitHub Pages<br/>packages.DOMAIN (proxied CNAME)"]
    Browser --> Edge
    CLI["osprey-pkg"] --> Edge["Cloudflare edge"]
    Edge --> Worker["edge.js Worker<br/>TLS ≥ 1.2, per-IP rate limit<br/>X-Edge-Secret + X-Edge-Host"]
    Worker --> Run["Cloud Run run.app<br/>8080 ingress, 8081 probe"]
    Run --> Supabase["Supabase Auth + Postgres<br/>transaction pooler, verify-full TLS"]
    Run --> KMS["Cloud KMS<br/>login + session keys"]
    Run --> GCS["Private source bucket<br/>read-only mount"]
```

| Path | What |
| --- | --- |
| `terraform/` | Every GCP and Cloudflare resource. Remote state lives in `gs://<project>-osprey-registry-tfstate`, one prefix per environment. `make _registry-infra-check` validates it with no backend (run in CI) |
| `cloudflare/edge.js` | Transport-only Worker: HTTPS redirect, TLS ≥ 1.2 (426), per-IP rate limit (429), overwrite `X-Edge-Secret` and `X-Edge-Host`, fetch the `run.app` origin |
| `supabase/roles.sql` | Restricted runtime logins and their exact column grants; idempotent, passwords through `\getenv` |
| `supabase/supabase-root-2021.crt` | Supabase's public root CA (SHA-256 `700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7`), mounted as `/run/catalog-ca/ca.pem` |
| `deploy.sh` | The operator command behind `make deploy` |
| `Dockerfile` | Native linux/amd64 API image, non-root, PostgreSQL client 17, PgBouncer |
| `scripts/packages/registry-pool.sh` | Entrypoint: starts the instance's PgBouncer from the mounted service file, then the API |
| `scripts/packages/registry-front.sh` | Starts HAProxy (`registry-front.cfg`) in front of the API's 16 request lanes, then the API [PACKAGE-HOSTED-LANES] |

## Generated, never typed

Terraform generates the edge secret and every database login password, and writes three pinned Secret Manager versions that Cloud Run mounts read-only:

- `/run/registry/runtime.json`: `apiHost`, `websiteOrigin`, `contentHost`, `edgeSecret`, `supabaseOrigin`, `supabasePublishableKey`, `loginKmsKey`, `sessionKmsKey`.
- `/run/catalog-service/pg_service.conf`: `[catalog]`, `[login]`, `[session-issuer]`, `[session-runtime]` and `[session-revoker]`, each a distinct login on the transaction pooler (port 6543).
- `/run/catalog-ca/ca.pem`: the Supabase root CA. PgBouncer connects upstream with `sslmode=verify-full`.

`scripts/packages/registry-pool.sh` is the image entrypoint [PACKAGE-HOSTED-DB-POOL]: it turns the mounted service file into a PgBouncer config (transaction pooling, one warm connection per login, verified TLS upstream) and a `/tmp/registry-pool/pg_service.conf` whose services point at PgBouncer's private Unix socket, then execs the API. Each psql transaction reuses an open upstream connection instead of a fresh TLS handshake.

The only operator-held credentials are the Cloudflare tokens, the Supabase access token and the GitHub OAuth client. `deploy.sh` generates the Supabase owner password and stores it in Secret Manager as `osprey-registry-<env>-db-owner`; it is used only for migrations. Terraform provisions separate image and migration build accounts, each with logging access and its own private source bucket with one-day object expiry. The operator needs permission to act as each account. The image builder compiles the migrator and receives writer access on the registry repository. The migration account pulls the verified image digest and runs the schema application as its sole step. The database step resolves one numeric owner-secret version for both migration and login provisioning. The database step removes the historical direct owner-secret grant from the default Compute service account before submitting the build. Read access to the Terraform state bucket is secret access.

## Database logins [PACKAGE-OWNERSHIP-RLS]

`roles.sql` runs after the DataProvider migration. Every login is `NOSUPERUSER NOBYPASSRLS NOINHERIT` with schema `USAGE`, and `anon`/`authenticated` lose all access to `registry`. `src/manager/api/tests/live` proves the same grants:

| Login | Grants |
| --- | --- |
| `registry_catalog_reader` | `SELECT` on `public_catalog` |
| `registry_login_runtime` | `pending_logins`: column `INSERT`/`SELECT` on the four flow columns, `DELETE` |
| `registry_session_issuer` | identity columns of `auth_bindings`/`principals`; `INSERT` session columns, `SELECT(id)` on `browser_sessions` |
| `registry_session_runtime` | identity columns; `SELECT` session columns, `UPDATE(last_used_at, token_envelope, refresh_id, refresh_started_at)` |
| `registry_session_revoker` | `SELECT(id, principal_id)`, `SELECT(id, credential_epoch)`; `SELECT`/`UPDATE(revoked_at, token_envelope)` on `browser_sessions` |

`catalog.sql` then creates the public catalog's one writer: `registry_catalog_writer` is `NOLOGIN` with `SELECT`/`INSERT`/`UPDATE` on `public_catalog` alone, owns the `SECURITY DEFINER` `registry.refresh_public_catalog()` (no `PUBLIC` execute) and refreshes row 1 with a one-hour lifetime at apply. `catalog-schedule.sql` has `pg_cron` repeat it every ten minutes, so the catalog never lapses into `503 registry.not-ready`; an empty registry is the valid `{"packages":[]}`.

## Releases [PACKAGE-HOSTED-RELEASE]

`.github/workflows/pages.yml` (the Deploy workflow) runs on every merge to `main`, after CI gated the pull request; `make deploy` or the Actions tab dispatches it again. It builds the website (`make _registry-website-release`), deploys it to GitHub Pages and checks the live bytes against the artifact. It also builds the image from that commit, pushes `api:<sha>` and rolls Cloud Run to the digest in the BuildKit export receipt. Operator releases take the digest from the successful Cloud Build result for that same image name. Terraform creates the service from the first CI-built digest and then ignores image changes. Rolling back means redeploying an older digest: `gcloud run services update osprey-registry-<env> --image=<repo>/api@sha256:…`.

Every merge to `main` migrates before the API rolls. The Deploy workflow's `database` job builds the migrator from that commit, then Cloud Build applies `schema.yaml` and checks installed forced RLS and policy metadata as the migration identity. The API rollout waits for both steps. `make deploy STEP=database` uses the same committed migration configuration and verifier.

For first-party workflow publication `[PACKAGE-HOSTED-PUBLISH-CI-COSIGN]` / `[PACKAGE-HOSTED-PUBLISH-CI-EXTRA-SECURITY]`, the registry owner seats approved GitHub accounts with `make deploy STEP=roster ROSTER_GITHUB_ID=<numeric-id> ROSTER_SLOT=<1-3>` after those accounts sign in. The command replaces the named slot. Confirm whose seat is being changed before running it. A seated package administrator then signs the grant for the exact workflow path, ref and GitHub environment. For Native, the `registry-release` environment allows only `main`; grant `refs/heads/main`. While `osprey-extra-security` is off, `@osprey/*` workflow releases proceed directly to collection and scanning without a per-release passkey cosignature; the release receipt tracks scanning and the appointed reviewer approves each version on `/approvals/`.

## Edge credential rotation [PACKAGE-HOSTED-EDGE]

`terraform apply -replace=random_password.edge_secret` writes the new secret to the Worker and to a new runtime config version together, so expect a few seconds of 403s while the revision rolls. For a zero-403 cutover, first deploy a runtime config with `edgeSecretOverlap: { secret: <old>, expiresAtUnixSeconds: <deadline> }`. The API accepts the retiring value only in the 15 minutes before that deadline.

## Local rehearsals

- `make _registry-migration-check`: the migration applied twice on disposable PostgreSQL.
- `make _registry-hosted-image-check`: the image with mounted config on both ports (needs Docker).
- `make _registry-website-check` / `make _registry-integration-check`: the packaged site in Chromium, against a fixture API and against the real API on PostgreSQL.

Production writes and hosted GitHub Actions publishing run live on `packages.ospreylang.dev` (`docs/DEPLOY.md`).

## Publication scan worker

The image includes `/usr/local/bin/registry-collect-once` to freeze one waiting intent and `/usr/local/bin/registry-scan-once` to process one quarantined submission. Run each command under its separately provisioned worker identity [PACKAGE-SECURITY-SCAN-VERDICT]. The API listener starts by default. The worker claims one pending submission or accepts its UUID as an argument. Mount the scanner’s PostgreSQL service file at `/run/registry-scan-db/pg_service.conf`, its PostgreSQL root CA at `/run/catalog-ca/ca.pem`, its pinned NAP configuration (`configId`, `agentRevision`, `apiKey`) at `/run/registry-scan/agent.json`, and immutable canonical bundles read-only at `/run/registry-quarantine/<submission UUID>/<sha256 hex>.json`. A missing mount, invalid digest or agent failure leaves the submission pending. A successful empty-queue run performs no remote scan. Terraform declares separate collector and scanner identities. The collector can create and read, but never delete or replace, objects in the private quarantine bucket; its mount needs the read. Its separate `collector-db` service file contains only the `registry_publication_collector` login. The collector identity can read this file and the database CA. Mount the collector’s App configuration at `/run/registry-collector/forge.json` with the string members `forgeAppId` and `forgeKmsKey` (the asymmetric key version resource name). The App asks GitHub which installation holds each repository, so no installation ID is configured. Set `TF_VAR_forge_app_slug` to the App's public slug (`github.com/apps/<slug>`) so the package editor links to its install page; an empty slug shows no link. Keep the API runtime secret on the API workload. Set `REGISTRY_OBJECT_BUCKET` to the quarantine bucket for the collector and the published-source bucket for the scanner. Both submit media inserts with a generation-zero precondition. A retry that encounters an existing object requires exact readback through the private mount. Without readback permission the job fails closed. The scanner can read the quarantine bucket and its own database and agent credentials. The database migration step provisions its password separately from the API service file.

To enable the one-shot job from a main deployment, provision the tool-free NAP configuration, add its JSON as a version of the `osprey-registry-production-scan-agent` Secret Manager secret, and set `TF_VAR_scan_agent_secret_version` to that numeric version for infrastructure deployments. Set `agentRevision` to `sha256:` followed by the lowercase SHA-256 of the exact response body from `GET /api/v1/configs/{configId}`. Save the response directly to a file, review the prompt, model, disembodied mode and empty tools list, then hash those bytes with `shasum -a 256`. The worker checks that digest before and after each scan. The database deployment copies only that configuration ID and revision from the same numbered secret version into the forced-RLS policy table. An empty Terraform version disables the job and clears the database selection during deployment. Set the collector’s `REGISTRY_SCAN_RESOURCE` to the Terraform output `scan_dispatch_resource`. After committing a frozen submission, the collector uses its own identity to start the configured job with its default arguments. It acknowledges delivery only after Cloud Run returns an operation. If delivery fails, the next collector run retries the committed job before fetching repository source. A lost acknowledgement may produce another execution. Scanner claims and immutable verdicts arbitrate duplicate work. The collector workload, GitHub App provisioning and signed-intent integration are tracked in the package-manager plan.

### Founding a publisher for a person

After the person signs in, `PUBLISHER_GITHUB_ID=<numeric id> PUBLISHER_HANDLE=osprey PUBLISHER_NAME=Osprey PUBLISHER_PACKAGES="json graphics native" make deploy STEP=publisher` calls the owner-only `registry.found_organization` and `registry.found_package`. The person becomes the custodian and each package's sole admin and publisher, exactly as if they had created them. Binding repositories and releasing stay with that person: each release needs their passkey and a reviewer's approval [PACKAGE-OWNERSHIP-RLS].

### Appointing a release reviewer

After the person signs in, the database owner can call `registry.appoint_release_reviewer(person, verified_issuer, github_account)` with the registry principal UUID, the configured identity issuer and the numeric GitHub account ID. Verify the returned UUID equals the intended principal. A NULL result means the identity checks failed. Repeating a successful appointment returns the same UUID. To withdraw review permission, the owner calls `registry.remove_release_reviewer(person)`; this also works after the identity has been suspended or its binding revoked.
