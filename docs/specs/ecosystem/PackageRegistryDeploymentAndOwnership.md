# Package Registry Deployment and Ownership

> **ONE WAY TO RELEASE.** A package version reaches the public registry one way only: a publisher signs an intent for a commit in the package's bound GitHub repository, and the registry fetches, freezes, scans and publishes that commit itself ([`[PACKAGE-HOSTED-PUBLISH-FLOW]`](#releasing-from-a-github-repository-package-hosted-publish-flow)).

**Status.** The hosted API implements public catalog reads and browser sign-in, session verification, refresh and logout. [The package-manager plan](../../plans/package-manager.md) tracks ownership enforcement, publication and production rollout evidence. The [publication and trust requirements](PackageRegistryTrustAndDiscovery.md) apply to every accepted release.

## Security boundary `[PACKAGE-HOSTED-BOUNDARY]`

The public website and API MUST enforce authorization in Osprey and independently constrain database access with Supabase PostgreSQL RLS. A valid login, organization membership, GitHub installation, or uploaded file MUST NOT by itself authorize publication. Every accepted release needs current scoped authority, the exact signed authorization, source verification and trust gates in the Registry Trust and Discovery spec.

The threat model includes hostile authenticated users, forged tenant IDs, stale/revoked sessions, removed maintainers, malicious source and prose, stolen credentials, replay, concurrent ownership changes, cache leakage, direct-origin access and compromised online components. Database owners and superusers can bypass RLS; independent signatures, witnesses and client verification protect release acceptance against database compromise. RLS does not establish publisher signatures or source safety. Availability and compromised publisher devices remain operational risks; “100% secure” is not a measurable acceptance criterion. All requirements below require retained passing evidence and independent security review before public writes.

The implementation language contract `[PACKAGE-IMPLEMENTATION-LANGUAGE]` applies: website application logic compiles from Osprey to WebAssembly; API, auth adapters, crypto, publication workers, tests and operational tooling are Osprey. PostgreSQL DDL, constraints, grants and RLS policies are declarative infrastructure. Package policy MUST NOT move into SQL procedures, JavaScript Workers or another package-specific host. Missing Osprey capabilities block rollout.

## Deployment topology `[PACKAGE-HOSTED-TOPOLOGY]`

```mermaid
flowchart LR
    subgraph Clients["Client devices"]
        Browser["Browser<br/>registry website (WASM)"]
        CLI["osprey-pkg CLI"]
    end

    subgraph CF["Cloudflare (DOMAIN zone)"]
        Worker["Transport Worker<br/>packages-api.DOMAIN<br/>packages-content.DOMAIN<br/>TLS ≥ 1.2 · per-IP rate limit<br/>sets X-Edge-Secret, X-Edge-Host"]
    end

    subgraph GCP["Google Cloud · us-central1"]
        API["Cloud Run: Osprey registry API<br/>:8080 ingress (edge-secret gate)<br/>:8081 probes only"]
        KMS["Cloud KMS<br/>sealing key"]
        GCS["Cloud Storage<br/>published source by digest"]
        SM["Secret Manager<br/>mounted config"]
    end

    subgraph SB["Supabase · us-east-2"]
        PG[("PostgreSQL + RLS<br/>catalog, releases, grants")]
        Auth["Supabase Auth<br/>GitHub OAuth"]
    end

    subgraph GH["GitHub"]
        Pages["GitHub Pages<br/>packages.DOMAIN (proxied CNAME)"]
        OAuth["OAuth app"]
        App["GitHub App<br/>bound commits"]
    end

    Browser -- "HTTPS GET static assets" --> Pages
    Browser -- "HTTPS JSON API (cookie session)" --> Worker
    CLI -- "HTTPS JSON API + downloads (bearer)" --> Worker
    Worker -- "HTTPS fetch to *.run.app<br/>(Host rewritten)" --> API
    API -- "Postgres wire, TLS :5432" --> PG
    API -- "HTTPS Auth REST" --> Auth
    Auth -- "HTTPS OAuth redirect/token" --> OAuth
    API -- "HTTPS Google API: encrypt/decrypt" --> KMS
    API -- "HTTPS Google API: read/write objects" --> GCS
    SM -. "mounted at start" .-> API
    API -. "HTTPS REST (planned publication workers)" .-> App
```

Production is the only hosted environment. A test environment is an exact copy of production (Prod → Dev), never provisioned from scratch, and is paused for now. Use distinct local and production Supabase projects, GCP resources, storage, GitHub OAuth applications, GitHub Apps, signing identities and secrets. The runtime region is `us-central1`, the cheapest US GCP region (Tier 1), and Supabase runs in `us-east-2`, the nearest Supabase region to it (Supabase compute costs the same in every region). Account IDs, domains and capacity limits MUST be inventoried before provisioning; reference projects' IDs and secrets MUST NOT be reused.

The website gets a dedicated hostname, separate from the existing language documentation site; the API gets a dedicated hostname. Exact hostnames are deployment inputs, not asserted existing DNS. Host the prebuilt WASM website on GitHub Pages at its custom hostname, behind a proxied Cloudflare CNAME. `.github/workflows/pages.yml` runs the required CI workflow on the exact `main` commit before deploying, then checks the live bytes against the deployed artifact. GitHub Pages sets no response headers, so every page carries its Content-Security-Policy and referrer policy as `<meta>`, and `404.html` is the client-rendered package page that answers `/packages/`, `/publishers/` and `/tags/`. GitHub also serves the site at its own addresses, outside Cloudflare; the site is public static bytes, and every write and data read goes through the API, which only the edge Worker can reach. Registry writes and all application data access go through the Osprey API. Hostile package documentation uses a third, cookieless origin per `[PACKAGE-PUBLISH]`. No service credentials enter a browser bundle. See [GitHub Pages custom domains](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site).

The registry runs Cloudflare → Cloud Run → Supabase with a host-rewrite Worker and shares no resource, rule or setting with any other deployment. Cloud Run routes by `Host`, and Cloudflare's Host override is not on the free plan, so the Worker fetches the service's `run.app` URL (the runtime sets `Host` to it). It overwrites `X-Edge-Secret` from a Worker secret binding and `X-Edge-Host` with the public hostname. The Worker is transport only: it makes no routing, authorization or package decision, so `[PACKAGE-IMPLEMENTATION-LANGUAGE]` still holds. All of that stays in the Osprey API. This replaces a GCP HTTPS load balancer, Cloud Armor and Certificate Manager (about US$20/month idle) with Cloudflare's free tier. The Worker's outbound fetch validates the Google-issued `run.app` certificate, redirects plain HTTP to HTTPS, refuses TLS below 1.2 (426) and rate-limits per client IP through a Workers rate-limit binding (429). The registry owns no zone-wide rule or setting, so it shares a zone without touching anything else in it. HSTS follows certificate and subdomain checks. Terraform (`src/manager/ops/terraform`) declares the Worker, routes, DNS (including the website's CNAME to GitHub Pages) and every GCP resource; `make deploy` drives it ([DEPLOY.md](../../DEPLOY.md)). See [Cloudflare Workers fetch](https://developers.cloudflare.com/workers/runtime-apis/fetch/) and [Google's ingress contract](https://docs.cloud.google.com/run/docs/securing/ingress).

## Database connections `[PACKAGE-HOSTED-DB-POOL]`

The Osprey runtime has no PostgreSQL client, so each API transaction is one `psql` run. A run MUST NOT open its own upstream connection: every API instance starts a local PgBouncer (`scripts/packages/registry-pool.sh`, the image entrypoint) before the API. It reads the mounted service file, keeps one warm connection per restricted login to the Supabase transaction pooler over `sslmode=verify-full` TLS, and pools in transaction mode, which matches one `BEGIN … COMMIT` per run. `psql` reaches it through a Unix socket in a `0700` directory under `/tmp`, with no TCP listener. The local service file carries no password, and each service name still maps to exactly one login, so `[PACKAGE-OWNERSHIP-RLS]` is unchanged. A malformed service file stops the instance before it serves. `src/manager/api/tests/live` runs the production journey through the same script and asserts that sequential transactions reuse one backend.

## Spend cap `[PACKAGE-HOSTED-SPEND-CAP]`

GCP spend cannot run past the monthly budget (A$50, in the billing account's currency). One project-wide budget emails at 50%, 90% and 100% and publishes every notification to Pub/Sub. A declarative Cloud Workflow (`src/manager/ops/spend-cap/workflow.yaml`) receives each notification through Eventarc and, once cost reaches the budget, unlinks billing from the project, which stops every paid resource in it. Its identity holds Project Billing Manager and nothing else of consequence. `make deploy` creates the cap before any other resource. Cloud Run is capped at one instance with request-based CPU billing, so normal traffic stays far below the budget; Cloudflare runs on the free plan. Supabase bills separately at fixed Micro compute per project, behind the organization's spend cap.

## Origin and HTTP controls `[PACKAGE-HOSTED-EDGE]`

- Cloud Run ingress is `all`, and its default `run.app` URL is the Worker's only origin; there are no domain mappings or revision-tag routes. Direct `run.app` requests reach the API process but are refused with 403 by the edge-secret gate before routing, auth parsing or database access. `max-instances` (default 2) caps what a direct flood can cost. Network-level refusal (load balancer and Cloud Armor) is a future upgrade, taken only when paying traffic justifies about US$20 a month.
- Registrar, Cloudflare, GCP, Supabase and GitHub administration require individual accounts, phishing-resistant MFA, least privilege and audited recovery; no shared administrator credentials. Enable registrar transfer lock and zone DNSSEC, verify DS records and separately secure registrar recovery. Restrict rule readers/editors because the edge header value is sensitive configuration. Review changes without replacing unrelated zone rules.
- The Worker MUST overwrite the client-supplied `X-Edge-Secret` and `X-Edge-Host` headers; both are on the duplicate-rejection list. The API checks a high-entropy (64-character, Terraform-generated) per-environment secret in constant time before routing, parsing auth or touching the database. Only then does it trust `X-Edge-Host` as the public host, ignoring the `run.app` `Host`. Missing production configuration prevents startup. The secret also blocks another Cloudflare tenant proxying the origin.
- Configure Cloud Run startup/liveness probes on a dedicated management port and minimal health handler returning no tenant, version, configuration or dependency data; Cloud Run exposes only the ingress port 8080, so that port is unreachable from the edge. No public handler is exempt from the secret gate. The Worker injects the secret for OPTIONS too. A direct OPTIONS request must not enter any business handler; preflight can only return an exact allowlisted CORS response. Probe-port isolation requires a test against the deployed environment, not an assumed health-path exemption.
- Kernel-check the hosted binary’s header whitespace, header value, request-target, cookie value and unsealed token byte predicates over all 256 inputs using Osprey IR-to-Lean. A compiled change admitting a backslash in the request target must fail verification.
- Reject unknown hosts, invalid methods, duplicate security headers, oversized headers/bodies and ambiguous encoding. Trust forwarded IP/protocol only through the validated ingress chain. Never use `CF-Ray`, `User-Agent`, `Origin`, CORS or a caller's user/scope header as authentication.
- Allow credentialed browser requests only from the exact website origin, with explicit methods/headers, `Vary: Origin`, and no wildcard origin. Cookie mutations require CSRF tokens and Origin validation. CLI bearer requests remain supported without browser challenges.
- Cache only anonymous public catalog responses and digest-addressed published objects. Session/auth endpoints, callbacks, mutations, private organization data and errors use `no-store`; bypass edge caching for Authorization and session cookies. No cache rule overrides these controls. Mutable security/status metadata obeys signed expiry and freshness in the Registry Trust and Discovery spec; revocation is never cached as an immutable release body.
- Target online status publication within ten minutes of an accepted yank/revocation, alert on breach and purge mutable status/catalog caches immediately. This operational target is not a cryptographic guarantee of instant client discovery: a withholding server can present a previously valid status until its signed 24-hour expiry under the Registry Trust and Discovery spec. Test this maximum freeze window and monotonic known-revocation refusal explicitly; do not advertise immediate global revocation.
- Enforce edge IP limits plus API limits keyed by verified principal, scope, package and operation. Bound login, invitation, enrollment and publication rates independently. Set worker queue, resource, spend and instance ceilings; reject excess work before collection/building. Record numeric limits and tested load in the release evidence.
- Website CSP restricts scripts/assets/connections to explicit required origins, denies framing, plugins and base injection, and applies `nosniff` and a restrictive referrer policy. Package source/data downloads are attachments from the content origin, never executable website assets.

## Authentication and GitHub `[PACKAGE-HOSTED-AUTH]`

Sign-in hierarchy: passkey, then GitHub, then nothing else. When the browser exposes `PublicKeyCredential`, the login screen's first, primary and largest action is passkey sign-in through Supabase Auth passkeys (conditional mediation where the browser supports it), and GitHub is the second, smaller action; without WebAuthn the screen offers GitHub only. No third method is added; one that already exists renders last and smallest. Supabase registers a passkey only for an authenticated user, so a first sign-in is GitHub and the signed-in screen then puts passkey enrolment first; the passkey is never faked or simulated. Supabase passkeys are beta: every passkey failure (unsupported browser, cancelled ceremony, options or verify error, Supabase outage) fails closed to the GitHub action and never yields a session. The relying-party ID is the website's host and its one origin is the website's HTTPS origin. The API proxies the passkey options and verify ceremonies so the session stays in the same `__Host-` cookie flow as GitHub. Enrolment is the signed-in person's own CSRF-guarded mutation: `POST /v1/auth/passkey/enrollment/options` relays Supabase's registration challenge under the session's sealed access token, with the challenge id only in the one-use `__Host-registry-passkey` cookie, and `POST /v1/auth/passkey/enrollment/verify` relays the attestation and expires that cookie on every outcome. `/publishers/mine/` offers **Add a passkey for sign-in** only while the person has no sign-in passkey; once one is enrolled, the section says so (which passkey, when it was added) and adding another device is a secondary action, never the primary call to action (#71). A refused, duplicate or cancelled ceremony says so and keeps nothing.

The initial interactive login provider is GitHub OAuth through Supabase Auth. Publishing additionally requires an enrolled WebAuthn credential and the exact assertion in the Registry Trust and Discovery spec. Configure recovery and additional login providers only after their account-linking and recovery tests pass; neither email ownership nor a provider username creates package authority.

Use Authorization Code + PKCE with one-use state, an API-held Supabase verifier and a ten-minute login transaction. GitHub's OAuth callback is the environment's exact Supabase Auth callback: Supabase validates its provider flow and exchanges GitHub's authorization code. Supabase then redirects its own authorization code only to the exact Osprey API callback allowlisted for that environment. Bind this callback to the initiating browser, verify state and reject replay, missing verifier, cross-environment callbacks and arbitrary `next` URLs. The API exchanges the Supabase code using its held verifier, then issues an opaque, host-only `Secure`, `HttpOnly`, `SameSite=Lax` session cookie, with server-side encrypted token storage. The WASM app uses API session endpoints; it does not require a browser Supabase SDK or token persistence in localStorage. The provider flow is documented in [Supabase's GitHub guide](https://supabase.com/docs/guides/auth/social-sign-in/auth-github).

The session issuer has INSERT access to `browser_sessions` and receives the generated session ID. The revoker has UPDATE access and can erase the encrypted token for the transaction’s cookie digest. Both use invoker-rights routines with forced RLS. Session rows and encrypted tokens must stay unreadable to both roles even if either accidentally receives SELECT [PACKAGE-OWNERSHIP-RLS].

Verify Supabase access tokens with pinned issuer/audience, an explicit RS256/ES256 algorithm allowlist, configured JWKS URL, signature, UUID subject, expiry and bounded clock skew. Never follow token-supplied key URLs or accept production HS256. Unknown keys get a bounded JWKS refresh; authentication fails if verification cannot complete. Default access-token life is ten minutes, browser inactivity limit thirty minutes, absolute session life twelve hours, and privileged reauthentication freshness five minutes. Check session revocation and principal suspension on every authenticated request, including private reads; logout invalidates the registry session immediately. For a browser session, a signed access token at or within five seconds of expiry enters the existing single-claim rotation flow before provider verification. Cached JWT signature validity alone does not prove a live session. See [Supabase session semantics](https://supabase.com/docs/guides/auth/sessions).

Keep a stable registry principal ID separate from mutable usernames/emails and Supabase's authentication subject. Bind it through verified provider identity `(issuer, provider, immutable provider subject)`; GitHub bindings use numeric user/organization/repository/installation IDs. A newly linked OAuth identity, automatic email match or recovered Supabase account does not inherit signing credentials or organization authority without the existing principal's fresh credential proof or the recovery ceremony. Test Supabase's actual [automatic identity-linking behavior](https://supabase.com/docs/guides/auth/auth-identity-linking); disabling a UI button is insufficient. An unapproved identity change denies all affected authenticated access, including private reads, until revalidation; only the isolated revalidation/recovery flow remains available.

The issuer and session-runtime identity policies apply the same conjunctive filters for the active GitHub binding, issuer, Supabase subject and numeric GitHub account. An active human principal is visible through that identity scope only when its binding matches. Deployment verifies the installed policy roles and predicates, and migration CI exercises both roles with identities created before the upgrade.

The GitHub OAuth login application and GitHub App for repository collection are separate credentials. Login grants no repository publication authority. The App is installed only on selected repositories, with read-only contents/metadata and only permissions required to verify current administration and installation access. Repository enrollment proves both scope publication authority and current forge-admin authority over the same expiring nonce. Ownership of a GitHub org name or App installation alone cannot claim an existing registry scope. Explicit, separately approved registry membership is authoritative; never auto-import all GitHub org members as maintainers.

Recheck installation status, stable repository owner/ID, configured branch reachability and current binding before every source collection and final publication. Suspension, uninstall, deletion or repository transfer freezes new writes pending revalidation; delayed webhooks cannot preserve authority. Verify webhook HMAC-SHA256 over the raw bounded body before parsing, deduplicate delivery IDs, reject replay and reconcile provider state. Webhooks can revoke/freeze, never grant publication authority. See [GitHub signature validation](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries).

The native CLI keeps the first matching loopback redirect in a private, per-attempt handoff directory that is removed when the wait ends. The listener accepts a GET to the callback path, ignores requests for other resources and closes on completion or timeout.

CLI login uses a one-use browser handoff bound to CLI PKCE, explicit confirmation and an exact loopback redirect; never send a bearer token through a URL. Store API-access credentials in the OS credential store; they cannot sign publications. Every human CLI publication invokes the browser's enrolled WebAuthn ceremony over the exact the Registry Trust and Discovery spec payload. CI authentication uses short-lived, audience-bound workflow identity mapped to an explicit package grant; its publication signature still follows the Registry Trust and Discovery spec. Delegated CI authority means a scoped workflow identity, never a third signature mechanism. Long-lived personal tokens and a generic service key are not publishing credentials.

## Organization ownership and package authority

[Organization Package Governance](OrganizationPackageGovernance.md) is the authoritative ownership/maintenance contract. Every package belongs to one organization and retains the canonical `@organization/package` key. Personal ownership and global leaf names do not exist. Each package has one non-null administrator drawn from that org's active memberships; only that administrator manages explicit per-package permissions. Multiple users may hold publishing and other permissions concurrently. Organization custodianship grants no implicit package authority.

The canonical typeDiagram and DataProvider migration define organization/membership identities, the single administrator FK, same-org permission grants, handovers, invitations, maintenance reports and governance events. Package administrator handover preserves org ownership; cross-org succession uses a new key and the existing 30-day ownership notice/recovery rules. Organization ownership, administrator permissions and maintenance rules live in the Organization Package Governance spec.

## Website and API surface `[PACKAGE-HOSTED-ROUTES]`

### Public package catalog `[PACKAGE-HOSTED-ROUTES-CATALOG]`

The catalog memo may serve a renewed projection only if its expiry is later than the API clock used for that read. A failed renewal may retain the previous projection only while its evidence is still valid.

Osprey Packages is the public website for finding, evaluating and downloading Osprey packages. A visitor can complete this journey without an account, editor or CLI.

The registry owns its navigation, search results, package descriptions, release pages, publisher profiles and package-management help on its own website. The download button may deliver bytes from the dedicated content origin. A link to the Osprey Language website is appropriate for optional language reference material; every registry journey must work when that website is unavailable.

For a public package navigation, the edge returns 200 when the public API lists the package, 404 when the API reports it missing, and 503 when the catalog lookup or HTML shell is unavailable. A missing or non-HTML shell receives a 503 with `Cache-Control: no-store`. The deployment smoke follows a published package link in Chromium and checks its HTTP status as well as the rendered package.

| Page or action | Required visitor experience |
| --- | --- |
| Browse at `/` | Open directly on a browsable catalog of published packages with a prominent search field. Each result links to the package and shows its scoped name, short description, latest release’s SPDX license badge and known security warnings. Visitors can browse further results without entering a query. Documentation is secondary navigation. |
| Release at `/release/` | Kept only as a redirect into the console: to the visitor's **Packages** when they have a publisher, to publisher creation when they have none. The header links **Publishers** and **Packages** instead `[PACKAGE-HOSTED-ROUTES-CONSOLE-NAV]`. The console `[PACKAGE-HOSTED-ROUTES-CONSOLE]`: the package editor when the visitor has a publisher, publisher creation first when they have none. The publisher names a commit, tag or branch in the package's bound GitHub repository. Start the authenticated publication flow here, preserve the destination through sign-in, show the selected package and bound commit, and return the status of the signed publication intent. |
| Search | Search by package name, organization or descriptive terms under the discovery rules. Give results a shareable URL, retain the query when returning from a package, and distinguish no matches from an unavailable catalog. |
| Read a package | Give every package a permanent page with its description, owning organization, available releases, dependencies, warnings and a link to the public profile of the publisher credited on each release. Show the latest release’s license and link directly to its notice documents when present. Make each release’s supplied license text readable from its badge. Serve hosted license text as plain text from the verified release bundle on the content origin. Each release retains its own license and attribution metadata under [PACKAGE-LICENSE-DISTRIBUTION]. Render notice text as plain text. |
| Read API documentation | Link each release to its own compiler-generated API reference beside its download action. Generate from that release’s source with its verified dependencies. Serve production documentation on the isolated documentation origin. |
| Download | Provide a browser download action on the package page for the selected eligible release. Show the release identifier and digest, and serve the matching source as an attachment through the existing digest-addressed source route. Enforce the release status and evidence rules on direct download requests too. |
| View a publisher | Give each publisher with public releases a permanent, shareable profile keyed by stable public identity. Show the publisher's public display name and link back to the packages and releases they published. Derive attribution from verified release records, so removing a publishing grant preserves historical credit. Exclude private memberships, grants, contact details and unpublished work. |

These are planned route contracts, not implemented endpoints. Preserve the existing folder-registry GET routes and their canonical `@organization/package` semantics. Control routes use immutable organization/package IDs; the API resolves and checks every ID relationship itself. In this table, `P` means `/v1/organizations/{organizationId}/packages/{packageId}`. It is notation for that exact scoped prefix, not an alternative unscoped route.

The catalog, publisher profiles and generated release documentation share the Osprey Packages header, typography, stylesheet and approved tabbed-drawer icon. Fix the header at the top of the viewport and reserve its height in the page layout. On narrow screens its menu links to packages, publishers, tags and upload. Use shared width, height and offset constants for the catalog banner across routes. The width fits the viewport and the height and top offset stay fixed. Use the same SVG for the header and favicon. Every reference page identifies its package and release and links directly back to the package.

| Website/CLI flow | API surface to implement | Required actor and boundary |
| --- | --- | --- |
| Browse by publisher or tag | The catalog links to publisher and tag directories. Publisher profiles link to their attributed releases. A tag gets a public browse page and package-page links when at least five distinct visible packages use it. | Use public release attribution and validated manifest keywords. Apply the same visibility and warning rules as catalog search. |
| Browse/search, package page, verified download | Existing `GET /v1/packages`, `GET /v1/packages/{scope}/{name}`, `GET /v1/releases/{digest}` and `/source`; search extends the catalog surface | Anonymous public projection only; every result displays its organization and known security warnings; no quarantined/private source |
| Publisher profile and published releases | `GET /v1/publishers/{publisherId}` and paginated `GET /v1/publishers/{publisherId}/releases` | Anonymous public attribution from verified releases. Package ownership and permission to publish remain governed by the Organization Package Governance spec. |
| Check a package name | `GET /v1/organizations/{organizationId}/package-name-availability?name=...` | Active member; resolve only this org/name pair, including its tombstones; never report global leaf-name availability |
| GitHub login and browser session | `GET /v1/auth/github/start`, `GET /v1/auth/github/callback`, `GET /v1/auth/session`, `POST /v1/auth/logout` | One-use PKCE/state for login; live identity for session reads; logout invalidates the registry session; API callback and return website are configuration-pinned; `GET /v1/auth/session` answers 200 `{"authenticated":false}` without a live session; every other session route answers 401 |
| CLI login `[PACKAGE-HOSTED-CLI-LOGIN]` | `GET /v1/auth/cli/start?code_challenge=…&code_challenge_method=S256&state=…&redirect_uri=http://127.0.0.1:{port}/callback` runs the browser login and an explicit confirmation, then answers 303 to that exact loopback URI with a one-use `code` and the `state` (60-second life); `POST /v1/auth/cli/token` with `{code, code_verifier, redirect_uri}` answers `{accessToken, expiresAt}` | The redirect URI is loopback-only and must equal the start request's; the code is single-use and bound to the PKCE challenge; the access credential is opaque, short-lived, kept in the OS credential store, authenticates API access only and never signs a publication; no bearer ever travels in a URL |
| Enroll/use publication or governance credentials | `POST /v1/auth/webauthn/enrollment-challenges`, `/enrollments`, `/assertion-challenges` and `/assertions` | Verified principal, exact action/payload/origin, single-use challenge and existing credential/recovery proof where required; generic step-up never substitutes for a signed release payload |
| Create an org and join it | `POST /v1/organizations`; `GET /v1/organizations/{organizationId}` | Credential-backed creator establishes the org/first custodian atomically; private views require live org membership; no package is owned by the creator personally |
| Invite, accept or remove an org member | `POST /v1/organizations/{organizationId}/invitations`, `POST /v1/invitations/{invitationId}/accept`, `POST /v1/organizations/{organizationId}/memberships/{membershipId}/revoke` | Current custodian under role/quorum rules; acceptance is by the exact intended principal with fresh proof; admin membership removal requires handover/recovery first |
| Create a package | `POST /v1/organizations/{organizationId}/packages` | Current org custodian and proposed active human admin's fresh acceptance bound to the exact org/key/new package ID; creation and its single admin are atomic; no zero-admin draft |
| View/grant/renew/revoke package permissions | `GET P/permissions`, `POST P/permissions`, `POST P/permissions/{grantId}/renew`, `POST P/permissions/{grantId}/revoke` | Current sole package admin for control; a subject may read their own grants; renewal `{"expiresAt"?}` retires the active grant and issues its successor in one step, and a refused renewal keeps the original; exact permission/member/expiry/authority epoch is bound to the signed decision; org custodians/publishers cannot delegate |
| Propose/accept/finalize admin handover | `POST P/admin-transfers`, `POST P/admin-transfers/{transferId}/accept`, `/finalize` and `/cancel` | Current admin's proposal, intended active human recipient's acceptance and guarded finalization after the hold; pending transfers grant no admin rights; exact expected admin and epoch must still match |
| Bind source repository | `POST P/repository-bindings` | Current package admin initiates management; the independent scope-publisher and forge-admin proof set from the Registry Trust and Discovery spec is still required; an operational publishing grant alone cannot rebind source |
| Edit a publisher `[PACKAGE-HOSTED-ROUTES-CONSOLE-PUBLISHERS]` | `PATCH /v1/organizations/{organizationId}` (display name, description); `POST /v1/organizations/{organizationId}/memberships/{membershipId}/role` (member ↔ custodian) | Current custodian under the governance role and quorum rules; the handle never changes |
| Pick a repository and release branch `[PACKAGE-HOSTED-ROUTES-CONSOLE-PACKAGES]` | `GET P/repository-candidates` (`{"installUrl"?, "repositories":[{id, fullName, defaultBranch, private}]}`: across every installation of the GitHub App, only the repositories GitHub reports the caller's GitHub account administers, plus the App's install page when the deployment names the App's slug; another account's repository, private or not, never appears) and `GET P/repository-candidates/{repositoryId}/branches` | Current package admin; lists only what an installation grants and the caller administers; every repository read uses the installation GitHub names for that repository, with a token narrowed to it; the editor links to `installUrl` to install the App or give it another repository, and without one asks the person to have the registry operators grant access; binding still goes through `POST P/repository-bindings` |
| Preview the release branch manifest `[PACKAGE-HOSTED-ROUTES-CONSOLE-PACKAGES]` | `GET P/manifest-preview` returns `{commit, name?, license?, summary?, keywords?, problem?}`: the `[package]` fields of `osprey.toml` in the bound subdirectory at the release branch head, read at that exact commit (at most 64 KiB), and `problem` when a release would refuse them (unparseable manifest, no `[package]` table, or a name other than the package's) | Live `publish-release` permission on the bound package; the repository, branch, subdirectory and package key come only from the binding; a missing manifest or branch answers 404 |
| Resolve a release source `[PACKAGE-HOSTED-ROUTES-CONSOLE-RELEASE]` | `GET P/source-resolutions?ref=commit:{sha}\|tag:{name}\|branch:{name}` returns the exact commit (hash, message, author, date) on the bound repository | Live `publish-release` permission; resolution grants nothing: the intent names the returned 40-character commit and the collector rechecks reachability from the release branch |
| Publish and inspect progress | `POST P/publication-intents`, `GET P/publication-intents/{intentId}/challenge`, `POST P/publication-intents/{intentId}/authorizations`, `GET P/publication-intents/{intentId}` | Live `publish-release` permission and exact WebAuthn/CI proofs; caller cannot mutate the frozen digests or actor; scoped progress never leaks another principal's private evidence |
| Yank, maintain or triage | `POST P/releases/{releaseDigest}/yank-requests`, `POST P/maintenance-reports`, `POST P/maintenance-decisions`, `GET/POST P/security-reports` | Yank requires `yank-release` plus independent status threshold; an active org member may report maintenance; decisions require `manage-maintenance`; an authenticated reporter may submit bounded security evidence, while private reads/triage require `manage-security` or the independent incident authority |
| Recover or move responsibility | `POST P/recovery-requests`; `POST P/succession-requests` | Live org custodians or pre-enrolled recovery principals may request recovery; current organizational authorities initiate succession. Submission grants no authority and cannot itself freeze another party's package; the existing logged proofs, quarantine/notice, recipient acceptance and independent review are mandatory; succession creates a new full key |
| Receive GitHub events | `POST /v1/webhooks/github` | Valid raw-body provider signature and deduplicated delivery; only configured events/IDs; can freeze/reconcile, never grant authority or publish |

The website must expose the organization context and effective permissions before every mutation, distinguish a proposal from completed control, and display why publication is pending/rejected/quarantined. An admin control screen must not imply the admin can publish without a grant. Browser/CLI clients submit the same typed commands to the same core; UI hiding is not authorization.

GET routes only observe state, including an already-issued publication challenge; they do not allocate an ordinal, create a challenge, change membership or consume authorization. Preserve the existing typed meaning of source/release digests instead of silently reinterpreting the folder-registry download contract.

Mutation contracts require one-use action proofs where specified, expected authority epochs, bounded payloads and idempotency keys bound to the principal, exact route and canonical request digest. Repeating the same accepted command returns its existing operation; using a key for different bytes returns conflict. Reject mass-assigned identity/admin/status fields. List endpoints use scoped cursor pagination. Return `401` for an invalid session, non-enumerating `404` for an inaccessible opaque ID, `403` for an authenticated actor lacking an operation within a visible scope, `409` for stale state/epoch or idempotency conflict, `429` for limits and `503` for unavailable security prerequisites. Every denial has a stable `application/problem+json` code and audit correlation; a dependency outage never becomes successful empty data.

## Rollout and incident control `[PACKAGE-HOSTED-CONTROL]`

Implement and test the four server-side modes before any promotion: `read-only`, `allowlisted-publishers`, `public-publishers`, `write-frozen`. Check the current durable mode/version at every sensitive mutation and queued publication boundary; mode-store failure denies writes, and stale permissive caches cannot extend authority. The allowlist only restricts already authorized principals. User-provided headers, query parameters and package grants cannot change a mode. Ordinary package administrators and org custodians have no deployment/incident privilege.

The deployment operator may advance a wave only with its recorded gate evidence. A separately credentialed incident operator may freeze writes or suspend a principal/org using an Osprey operations job independent of the public Cloudflare/API route. Its narrow database role can append incident/control decisions and apply the corresponding deny state, but cannot reassign package admins, grant permissions, change digests or mark releases eligible. Independent signed status revocation still requires the Registry Trust and Discovery spec's security threshold. Unfreezing after an incident needs deployment plus independent security approval and a new successful rehearsal; it cannot reactivate revoked grants/nonces or bypass audit gates. Test the incident path while the public edge/API is unavailable.

Rollout wave progression and operational gates are delivery targets, not
implemented yet. A rollout wave is one of `read-only`, internal publishers
(explicit enrolled staff/org allowlist for at least 24 hours), invited
organizations (fixed invited organizations for at least 48 hours), then public
enrollment. For a new API revision within each wave, traffic progresses
1% → 10% → 50% → 100%, holding each step at least thirty minutes and requiring
at least one hundred successful synthetic/API checks plus completed
publication/revocation probes. With sparse traffic, synthetic probes MUST be
actively run; elapsed time alone never promotes.

Initial operational gates: API 5xx below 1% over fifteen minutes, metadata p95
below one second excluding explicit cold-start probes, no outbox item stalled
beyond five minutes, zero unexplained proof/RLS/origin failures, and all signed
metadata within its freshness window.

Alert on denied cross-scope attempts, privilege/policy drift, identity/owner
changes, secret/JWKS failures, GitHub suspension, queue/outbox age,
signature/witness freshness, digest mismatches and unexpected storage writes.
Log request/trace/principal/scope/package/operation IDs and policy versions,
but never cookies, tokens, private source or secret values.

## RLS enforcement `[PACKAGE-OWNERSHIP-RLS]`

RLS is critical: it is the registry's authorization boundary, not a second opinion on the API's. The whole system MUST stay protected even if every endpoint let any authenticated user in: with all API authorization checks removed, a signed-in principal still reads and writes only the rows its own verified identity, memberships and package grants admit, because the database decides each row. No table is reachable by a runtime role without `ENABLE` and `FORCE ROW LEVEL SECURITY` and policies for every operation it is granted; a table, grant or route that relies on endpoint checks alone blocks rollout. The live suite proves this against real PostgreSQL by issuing each role's statements directly, bypassing the API.

Roles, grants, policies and functions are declared only in the DataProvider migration YAML (`src/manager/ops/supabase/migrations/schema.yaml`); hand-written SQL or DDL is illegal in this repository, so the deployed boundary is exactly the reviewed declaration.

DataProvider is used for one thing only: migrating the database. DataProvider Migrations apply that YAML and nothing else in DataProvider is used; the registry MUST NOT query data through DataProvider, its generated data-access code or LQL. The API reads and writes data only by calling stored procedures and functions that the migration YAML declares under `functions:`; each restricted role is granted `EXECUTE` on exactly the routines its workload needs, and RLS still decides every row those routines touch.

Use private application schemas, not automatically exposed `public` tables. Disable unused Data/GraphQL/Realtime interfaces and exclude registry schemas from exposed schema lists. Revoke schema, table, sequence and function defaults from `PUBLIC`, `anon`, `authenticated` and generic service roles; explicitly grant only required operations to dedicated application roles. Direct Supabase REST/RPC/GraphQL/Realtime requests MUST NOT become an alternate publishing or administration API. See [Supabase API hardening](https://supabase.com/docs/guides/api/securing-your-api).

The API connects through TLS-verified Supabase pooling as a dedicated restricted login, never `postgres`, a schema owner, superuser, `BYPASSRLS` or service-role key. It cannot SET ROLE to an elevated role, create objects/functions, change policies/grants or execute arbitrary definer routines. Runtime, migrator, collector, eligibility writer and audit roles are separate; the public API cannot obtain worker/admin database credentials. Each runtime role has both `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` on accessible tables and no TRUNCATE/DDL/owner privileges. `FORCE` does not constrain a superuser or `BYPASSRLS` role. See [PostgreSQL RLS semantics](https://www.postgresql.org/docs/current/ddl-rowsecurity.html).

Authenticated request database work begins an explicit transaction, then parameterizes transaction-local identity settings from a cryptographically verified token and live registry session: principal, auth subject, session, selected scope, freshness and authority epoch. Private/mutation policies require a non-null active principal/session and look up current membership/package grants in the database. Anonymous reads use a separate restricted public-reader role with SELECT-only RLS policies limited to published projections/objects and signed public status; it has no private-table grants, no session-setting authority for authenticated work and no writes. A caller-provided scope may select a resource but cannot establish membership. JWT user metadata and cached org-role claims are never authorization truth. Commit/rollback clears identity; query cancellation, errors and connection reuse MUST preserve this isolation. Missing transaction/context on an authenticated operation returns an explicit internal error and performs no query. This custom trusted API context is not a claim that `auth.uid()` works without configuration; select one documented context source and test every policy against it.

RLS predicates MUST cover SELECT, INSERT `WITH CHECK`, UPDATE `USING` and `WITH CHECK`, and DELETE separately. Rechecking both old and new ownership prevents reparenting. Use restrictive tenant/status predicates so another permissive policy cannot OR away the boundary. Column grants and immutable-key constraints protect ownership, roles, signer identity, status and digests; row visibility alone is insufficient. Application roles cannot supply arbitrary approval/quorum evidence or change a job's package/actor/digest to satisfy a policy.

Keep authorization facts readable without recursive policies: ordinary roles can read their own active membership/grant rows, while dedicated administration operations use narrowly scoped role grants and predicates. Do not solve recursion with a general `SECURITY DEFINER` or `USING (true)` administration role. Any unavoidable definer helper needs a separate reviewed specification, pinned search path, restricted owner/EXECUTE and adversarial tests; until then it blocks rollout. Authorization transitions and proof verification remain in Osprey; database constraints/policies independently enforce which rows and columns those transitions may touch.

Ownership/role/grant mutations and publication finalization use serializable transactions, a consistent scope → package lock order, expected authority epochs, unique reservations and bounded retries. All competing revocation, transfer and grant paths acquire the same authority locks. A finalization may commit before a removal, or fail after it; stale authority must never commit after removal. External builders/logs cannot share a DB transaction: use an idempotent outbox and durable frozen operation identity. Independent signers revalidate the exact authorization/epochs before signing. Only the eligibility writer can project a fully proved release; API users cannot INSERT/UPDATE it directly. A crash, timeout or log failure leaves a retryable pending operation, never premature eligibility.

RLS protects a trusted API's verified identity context, not a fully compromised API holding database credentials and forging that context. Restrict credentials/network/SQL execution, parameterize all queries, and retain independent publication signatures. Test this boundary explicitly rather than claiming a GUC authenticates itself.

### Publisher console `[PACKAGE-HOSTED-ROUTES-CONSOLE]`

**The site has exactly five workflows**, and the console is built around the last three:

1. **Register**: Continue with GitHub creates the account (`[PACKAGE-HOSTED-AUTH]`).
2. **Sign in**: passkey, then GitHub (`[PACKAGE-HOSTED-AUTH]`).
3. **Edit publishers**: create a publisher, edit it, manage its members (`[PACKAGE-HOSTED-ROUTES-CONSOLE-PUBLISHERS]`).
4. **Edit packages**: create a package, connect its source repository on GitHub and release branch, edit it (`[PACKAGE-HOSTED-ROUTES-CONSOLE-PACKAGES]`).
5. **Release a package from a commit**: pick the commit, sign with the passkey, watch it publish (`[PACKAGE-HOSTED-ROUTES-CONSOLE-RELEASE]`).

Everything else (browsing the catalog, reviewing) supports these five. No page asks a person to type an internal ID.

**Header** `[PACKAGE-HOSTED-ROUTES-CONSOLE-NAV]`: signed out, the header's only action is **Sign in**. Signed in, its main buttons are **Publishers** (your publishers and their editor, at `/publishers/mine/`) and **Packages** (the packages of your publishers and their editor, at `/packages/mine/`), then **Docs**, the signed-in identity and **Sign out**. The header is pinned to the top of the viewport and keeps one height on every page, signed in or out, before and after the session check: nothing in it appears, disappears or resizes while a page loads (#69).

**Home dashboard** `[PACKAGE-HOSTED-ROUTES-CONSOLE-HOME]`: signed in, `/` is the person's dashboard: each of their publishers with its packages. Each package row shows its latest published version, any release in progress in words (fetching, scanning, awaiting review, approved, rejected) linking to that release's status page, and its Release and Settings actions. Public search and browse stay below it. Signed out, `/` is the public landing page (#78).

**Docs** `[PACKAGE-HOSTED-ROUTES-CONSOLE-DOCS]`: guides live under one Docs section (`/docs/…`) with its own sub-navigation listing every guide: getting started, installing and consuming packages, publishing (connecting a source repository, releasing, review), and the package manager reference. `/publishing/` and `/guide/` move under it. The header's **Docs** entry opens the section; the footer links the same pages, and every footer link under Packages and Publish (including **Package manager docs**) stays on the registry's own site; only the Osprey and Community columns leave it (#72, #77).

**Page frame** `[PACKAGE-HOSTED-ROUTES-CONSOLE-FRAME]`: every page's hero block (back link, title, art) is in the static HTML and renders on first paint, before any script or API call. Content that waits on the API shows a visible spinner with a short label in its place until it arrives, then a result, an explicit empty state or a worded error with Retry. No page renders a blank region (#70).

**Plain words** `[PACKAGE-HOSTED-ROUTES-CONSOLE-WORDS]`: the console never says “link” or “unlinked” on its own. A package's GitHub binding is its **source repository**: “Connect to a source repository”, “No source repository yet”, “Connect 29 packages to this repository”. Each page states what the action does and why: the registry builds every release only from that repository, branch and folder, and the person connecting it must administer the repository on GitHub (#74).

The signed-in publishing journey is a console of editors, not a single form. A **publisher** here is the organization that owns packages under [Organization Package Governance](OrganizationPackageGovernance.md); people credited on releases keep their own profiles under `[PACKAGE-HOSTED-ROUTES-CATALOG]`. Every console action calls the control routes below; the browser decides nothing the API does not recheck. The four-step `/release/` form (found an organization, create a package, link a repository, release a commit on one page) is replaced by these editors.

#### Publishers `[PACKAGE-HOSTED-ROUTES-CONSOLE-PUBLISHERS]`

- **Create** at `/publishers/new/`: handle and display name. The creator becomes its first custodian.
- **Edit** at `/publishers/{handle}/settings/`: display name and description; the handle is immutable.
- **Members and ownership**: invite a person by GitHub login, accept or decline an invitation, change a member between `member` and `custodian`, remove a member, and hand custodianship over. Every change follows the governance rules: fresh signatures, acceptance by the receiving person, authority epochs and notifications.
- **Package permissions**: from the publisher, a package administrator grants, renews, sets an expiry on and revokes `publish-release` and the other per-package permissions for individual members. A custodian sees the grants but cannot issue them unless they are that package's administrator.
- A person with several publishers picks one from a switcher; the console remembers the last one used.
- **The public publisher list** at `/publishers/` lists every active publisher (handle, display name, package count, link to its page), whether or not it has published a version yet. It is read from the API, not derived from the public catalog of published versions. An empty list says so in words (#75).

#### Packages `[PACKAGE-HOSTED-ROUTES-CONSOLE-PACKAGES]`

- The package editor is available only to someone with at least one publisher. Every **Publish a package** call to action on the site goes to the package editor. Without a publisher it goes first to publisher creation, then continues into the package editor for the new publisher.
- **Create** at `/publishers/{handle}/packages/new/`: package name, then the source repository. **Edit** at `/packages/@{handle}/{name}/settings/`: repository binding, release branch, subdirectory, and the administrator's permission grants. The name is immutable once created.
- **Linking the GitHub repository is part of creating or editing the package**, not a separate step. The editor installs or reuses the registry's GitHub App on a chosen repository and lets the administrator pick the repository by name (never by typing a numeric ID), the **release branch** from that repository's branches, and the subdirectory. The release branch picker **defaults to the repository's default branch** (`defaultBranch` from `GET P/repository-candidates`, e.g. `main`). Any other branch is a deliberate choice by the administrator; the editor never preselects a branch by name order, recency or any other rule. Binding still records the stable repository ID and requires the independent GitHub verification of `[PACKAGE-HOSTED-PUBLISH-FLOW]`. Changing the binding is a rebinding under the same rules.
- **Your packages** at `/packages/mine/` is a compact list, one row per package: the package key at body heading size, its next version, its source repository and branch (or “No source repository yet”), and the row's actions (Release, Settings) inline. A publisher with dozens of packages sees at least a dozen rows on one laptop screen; no row is a full-width card with a display-size heading (#68).
- The editor shows the package's manifest fields (`name`, `license`, `summary`, `keywords`) as read from the release branch head and flags any that would be refused at release.

#### Releasing `[PACKAGE-HOSTED-ROUTES-CONSOLE-RELEASE]`

- **Release** is an action on a bound package's page in the console, at `/packages/@{handle}/{name}/release/`.
- The publisher names the source as a **commit**, a **tag** or a **branch**. A branch means its latest commit at the moment the intent is created; a tag means the commit it points to. The API resolves the name through the GitHub App to one exact 40-character commit. It shows that commit (hash, message, author, date) before signing, and the signed intent always names that exact commit. Moving a branch or tag afterwards changes nothing. The resolved commit must be reachable from the release branch, as for a named commit; a tag outside it is refused.
- The release page has **no branch picker**. It releases from the package's bound release branch, which it names with a link to the package settings; changing the branch is a rebinding there. A historical branch (e.g. `history`) is never the release branch of an `@osprey` package.
- **One panel, one tap, one passkey prompt `[PACKAGE-HOSTED-ROUTES-CONSOLE-RELEASE-PANEL]`.** The page is a single panel and the common release needs no input but the tap and the passkey:
  1. On load the page resolves the head of the release branch (`GET P/source-resolutions?ref=branch:{branch}`) without being asked. The panel shows that commit as a **preselected radio**, **Latest on `{branch}`**, with its short hash, message, author and date. The version is shown as text: the next ordinal in the current epoch.
  2. The publisher taps **Request release**. It is the panel's only button.
  3. That single tap requests the intent (`POST /v1/packages/{packageId}/releases`) and goes straight on to the passkey challenge. The browser's passkey prompt is the next thing the publisher sees. If no passkey is enrolled, the panel offers **Enrol a passkey** instead, and signing follows the enrolment with no further tap. If the prompt is cancelled or fails, the panel keeps **Sign with your passkey** so they can retry.
- **No Resolve button, no source field, no second panel.** The page has no **Resolve** button and no **Release latest from `{branch}`** button, and it never shows the Commit/Tag/Branch fieldset or the **Source value** field. **Request release** is never shown disabled waiting for a resolution.
- **Another commit goes through a modal `[PACKAGE-HOSTED-ROUTES-CONSOLE-RELEASE-MODAL]`.** The panel's second radio, **Another commit, tag or branch…**, opens a modal dialog with the Commit/Tag/Branch choice, the **Source value** field and **Use this commit**. That dialog is the only place on the page that resolves a source.
  - A good resolution closes the dialog and adds the commit to the panel as a third, checked radio with its hash, message, author and date. Releasing it is then the same single **Request release** tap.
  - A refusal (unknown ref, a tag or commit outside the release branch) stays inside the dialog, worded under its field.
  - Cancelling the dialog rechecks **Latest on `{branch}`**.
- The signed intent always names the exact 40-character commit the checked radio shows. A request without a checked, resolved commit is refused before anything is sent.
- If the release branch head cannot be resolved (the branch is gone, or GitHub refuses or fails), the panel says so in words. The modal stays available.
- The version defaults to the next ordinal in the current epoch. The page never asks for it; a new epoch is an explicit choice made through the CLI (`osprey-pkg publish --breaking`).
- The first release and every later one use the same panel. Once the package is bound, a later release asks only for the tap and the signature.
- **After signing, the release page follows that release `[PACKAGE-HOSTED-ROUTES-CONSOLE-RELEASE-STATUS]`.** Signing lands on `/packages/@{handle}/{name}/release/?release={intentId}`, never on the public package page, which has nothing to show until a version is published. Its **Release status** section reads `GET /v1/publications/{intentId}` and shows the version, the frozen digest and the state in words: still fetching (no submission yet), scanning, waiting for a reviewer, approved (with a link to the public package page) or rejected with the scanner's findings. An appointed release reviewer sees **Approve e{epoch}.r{ordinal}** there, which posts `POST /v1/reviews/{intentId}/{digest}/approve` for exactly the digest on screen; the section shows for every signed-in person, so a reviewer who administers nothing in the package still reviews from the same link. No page asks anyone to type a submission ID.

#### Controls `[PACKAGE-HOSTED-ROUTES-CONSOLE-CONTROLS]`

Every console control uses the registry's own styles. Selects, text and search fields, buttons, radio groups and switchers share the site's typography, colour, border, focus ring and 44 px minimum target. No control shows unstyled native browser chrome. A disabled control looks disabled and says why next to it. Every field has a visible label, its format before validation, and errors tied to it with `aria-describedby`. Headings use the site's heading typeface, not the monospace code face.

## Source publication and storage `[PACKAGE-HOSTED-PUBLISH]`

Accept repository IDs only as canonical decimal strings from 1 through 9223372036854775807, the range of the database column.

Organization, package, repository and release requests carry exactly their declared fields: an extra, missing or mistyped field rejects the request before any lookup or forge call. The repository binding's subdirectory is a string; the empty string selects the repository root, and no other value defaults to it.

Verify each supported release-path function against its compiled IR with Osprey IR-to-Lean. Check canonical JSON literal bytes, the JSON scanner’s plain ASCII bytes and the package-name alphabet over all 256 byte values. A proof gate must reject translation failures and exercise a deliberate mutation that contradicts its theorem. Record unsupported operations and cover their observable behavior at the request boundary until the translator can model them.

A publisher releases from GitHub: they submit a signed intent for a commit in the package's bound repository. Package-file upload is not implemented, so the API and storage refuse tar, multipart and arbitrary-byte publication. Cloud Storage object creation for quarantined and published source must use the generation-zero precondition. A conflicting insert may acknowledge a retry only after exact byte verification. Before requesting a scan, the collector derives the license, summary, ordered keywords and notices from the frozen source and records a SHA-256 commitment to those four fields. The scanner independently derives the same fields. Forced row-level security permits the initial public release only when its catalog fields match the frozen commitment and its warning array is empty. Submissions predating the commitment remain ineligible for new publication until reconciled with independently verified source. Publication retries must match the stored eligible release’s license, summary, keywords and notices before returning its ID. The registry fetches the exact revision using its scoped GitHub App, validates source and declared data, and freezes the canonical source digest before any build. Keep all source limits, forbidden payloads, credential thresholds and final-authorization rules from `[PACKAGE-PUBLISH]` unchanged.

### Releasing from a GitHub repository `[PACKAGE-HOSTED-PUBLISH-FLOW]`

If the identity provider rejects the publisher’s session during signing, the portal returns to sign-in. After authentication it reopens the same reserved intent and requests a fresh passkey challenge. Approval uses the authenticated reviewer session on the exact digest shown in the release receipt. My packages lists accepted, unapproved receipts for packages visible to an appointed reviewer who is signed in.

Before a bind or rebind, the registry reads the proposed folder’s `osprey.toml` at the resolved branch head and compares its declared package key with the target package. A missing, malformed or mismatched manifest refuses the request before any binding, intent or quarantine change. Collection must independently validate the frozen commit.


This is the only way a package version enters the public registry: the website, the CLI, operators and tests all go through it. Every step fails closed: a failure publishes nothing.

1. **Bind the repository, once,** in the package editor `[PACKAGE-HOSTED-ROUTES-CONSOLE-PACKAGES]`. An organization admin installs the registry's GitHub App on the one selected repository and enrolls it for the package. The API and repository table accept branch names of 1–255 ASCII bytes using letters, digits, hyphens, underscores, dots and slash separators. Reject `HEAD`, a leading hyphen, a trailing dot, consecutive dots, and any component that is empty, starts with a dot or ends in `.lock`. Enrollment records GitHub's stable numeric repository ID, the subdirectory and the branch, and proves registry publication authority and GitHub admin authority over the same expiring nonce `[PACKAGE-HOSTED-AUTH]`.
2. **Sign in.** Passkey or GitHub. Signing in grants no publication authority.
3. **Name the commit.** On the package's release page `[PACKAGE-HOSTED-ROUTES-CONSOLE-RELEASE]` or in the CLI the publisher names a commit, a tag or a branch; the API resolves it through the GitHub App to one exact 40-character commit before anything is signed. No file, archive or URL is accepted. The commit must be reachable from the bound branch of the bound repository. Before a version is reserved, the intent table’s insert policy requires a current `publish-release` grant for that package, the authenticated principal and the current package and membership authority epochs.
4. **Sign the intent.** The publisher authorizes exactly that package, repository ID, commit and version with their enrolled WebAuthn credential over a one-use challenge. A session cookie or stored access token never signs a release `[PACKAGE-PUBLISH]`.
5. **The registry fetches.** The collector reads that exact commit from the stable repository ID through the GitHub App's read-only access. Nothing comes from the publisher's machine, and no publisher-supplied location is followed. An unclassified native declaration is a terminal refusal of that signed intent. The collector records it under its own restricted role and excludes only that intent from future collection. Temporary forge and transport failures leave their intents eligible for retry.
6. **Freeze.** The registry validates and canonicalizes the source, rejects every forbidden payload, computes the canonical source digest and stores the snapshot in the private content-addressed store. The digest never changes afterwards `[PACKAGE-SOURCE-CANONICAL]`.
7. **Scan.** The frozen source goes to the security-scan agent. A rejection ends the job and records the findings `[PACKAGE-SECURITY-SCAN]`.
8. **Approve.** A release reviewer approves that exact version and digest `[PACKAGE-SECURITY-SCAN-APPROVAL]`.
9. **Publish.** The worker attempts to publish one previously approved version before attempting one pending scan. It runs both operations and reports failures to the scheduler. Recording an approval wakes the collector, and an idle collector run wakes the scanner, so approval never waits for another release to be requested. The hourly collector schedule retries delivery. The scanner marks the public catalog dirty in the same database transaction as a new eligible release. Forced RLS withholds the old projection from catalog readers until the dedicated writer rebuilds it from eligible releases. The API refreshes on its next catalog database read, within 60 seconds on an active instance, then Browse, By publisher, By tag and the package page can display the new version. Installers verify the same source digest (#79).

### Releasing from a GitHub Actions workflow `[PACKAGE-HOSTED-PUBLISH-CI]`

A workflow can initiate a package release automatically. Every version still goes through `[PACKAGE-HOSTED-PUBLISH-FLOW]`: the registry fetches, freezes and scans the source, and an appointed reviewer must approve that version before it becomes public. The workflow signs with an ephemeral key certified by Sigstore's Fulcio under `[PACKAGE-TRUST]`. First-party workflows also require the passkey cosignature specified below.

- **Workflow grant `[PACKAGE-HOSTED-PUBLISH-CI-GRANT]`.** A package admin creates a workflow publisher in the package editor and signs the grant with their passkey. The grant names:
  - the bound repository's numeric ID, which must equal the package binding;
  - one workflow file path (e.g. `.github/workflows/release.yml`);
  - one exact ref: `refs/heads/<release branch>`, or a tag pattern `refs/tags/<prefix>*`;
  - optionally a GitHub environment name;
  - an expiry of at most 365 days.

  It is stored as a `workflow` principal holding `publish-release` for that one package. A workflow principal is never a custodian, never administers and never grants. Revoking the grant, rebinding the package or changing its release branch ends it at once.
- **Workflow identity `[PACKAGE-HOSTED-PUBLISH-CI-IDENTITY]`.** The job requests a GitHub Actions OIDC token with audience `packages-api.ospreylang.dev`. The API verifies it against GitHub's published keys (issuer `https://token.actions.githubusercontent.com`, RS256, lifetime of 10 minutes or less, `nbf`/`exp` checked). It then matches `repository_id`, `workflow_ref`, `ref` and `environment` to exactly one current grant. When GitHub also supplies `job_workflow_ref`, it must equal `workflow_ref`. A grant authorizes one workflow identity.
  - The token may only create a release intent, and only for its own `sha` claim: the commit the workflow is running. It names no other commit, tag or branch. That commit must still be reachable from the bound branch.
  - The client accepts an HTTPS origin made of a DNS host and an optional numeric port. It checks the origin before requesting a credential and uses the same authority as the OIDC audience and registry request destination. The runner's credential endpoint also requires HTTPS.
  - The client requires a full `GITHUB_SHA` from the runner before requesting an intent. Before invoking Cosign, it checks that the registry payload names that same commit and verifies the returned DSSE framing.
  - The registry records the invocation URI derived from the token's repository, `run_id` and `run_attempt` as immutable intent identity.
  - `pull_request` and `pull_request_target` events, and forks, are refused.
  - The token is API access only; it never signs.
- A workflow requesting automatic numbering sends its breaking or non-breaking intent. PostgreSQL serializes version reservations by package and finds the newest epoch and ordinal across all reservations. The canonical payload returns the reserved version before signing. The public catalog never assigns a workflow version.
- A browser release request can resume an unsigned intent only for the same publisher, package, commit and epoch, under the current repository binding and publication permission.
- **Workflow signature `[PACKAGE-HOSTED-PUBLISH-CI-SIGNATURE]`.** The workflow signs the intent's DSSE pre-authentication encoding with an ephemeral P-256 key. Fulcio certifies that key for the same workflow run, and the signature is logged in Rekor. The API accepts the resulting Sigstore bundle only when all of these hold:
  - the certificate chains to the Fulcio roots pinned in this repository, which are rotated only by a reviewed change;
  - the certificate's Fulcio extensions match the grant: issuer, Build Signer URI, Source Repository Identifier, Source Repository Ref and Build Trigger;
  - the Source Repository Digest equals the intent's commit;
  - the Run Invocation URI (OID `1.3.6.1.4.1.57264.1.21`) equals the original invocation URI, including the attempt number;
  - a grant with a deployment environment requires the Deployment Environment extension (OID `1.3.6.1.4.1.57264.1.23`) to name that exact environment;
  - the signature verifies over the exact intent payload;
  - the Rekor entry's signed timestamp, checked against the pinned Rekor key, falls inside the certificate's validity.

  The registry refuses a mismatched bundle. The collector independently repeats the checks against the stored invocation and grant. A workflow intent without recorded invocation evidence cannot advance. Accepted bundles are retained as authorization evidence like passkey assertions.
- The composite action downloads the requested release archive and checksum bundle over HTTPS with bounded retries. It verifies the checksum manifest against the exact release tag's signing identity, then verifies the archive before extracting or running it.
- The client reports success only after the registry returns HTTP 200 with the submitted intent ID and status `authorized`. The composite action emits that intent and its links only after the client process succeeds and reports an unambiguous authorized intent. The public registry receipt tracks scan and reviewer approval. The first-party cosign link opens the exact intent for the second publisher's passkey.
- **Limits.**
  - A GitHub account takeover that can push to the granted ref, or edit the granted workflow, can release through this path. Branch protection on GitHub and the registry's scan and review are the controls.
  - The passkey path has no such exposure, so the console marks each version with how it was signed.
  - `@osprey` packages need two of three distinct enrolled publication principals `[PACKAGE-HOSTED-PUBLISH-CI-COSIGN]`. The workflow's verified Sigstore bundle is one, and counts only when a seated roster member signed its grant. The second is a passkey cosignature over the same intent by a different, enrolled `@osprey` member holding `publish-release` for that package and seated on `@osprey`'s publication roster (three slots, filled only by the database owner), made from the intent's release page with the same WebAuthn ceremony as a passkey release. The collector takes an `@osprey` workflow intent only when both exist; a session, an approval or a second workflow never counts as the second principal. Other organizations' workflow intents need no cosignature.
- **Rollout.** Workflow releases stay disabled in production until grant, identity and signature verification, the CLI and a live end-to-end release from a real workflow all pass.

The repository table admits a bind or rebind only when the administrator's session consumes a still-current GitHub verification for its exact package, authority epoch, repository ID, branch, subdirectory and numeric GitHub account. The session requests the check, and the separate collector role queries GitHub and records the decision. Checks expire five minutes after request and can be consumed once. The console retries the same binding while verification is pending. An API assertion of GitHub administration alone never satisfies the insert or update policy.

A release intent pins the binding's consumed verification ID at reservation. Collection admission and final publication require that ID and the repository ID to match the current binding. Each rebind uses fresh verification. Scan and approval receipts from the previous binding remain evidence, and restoring the same repository, branch and subdirectory never restores their publication authority. An intent created before verification IDs were recorded stays eligible only while its binding also predates those IDs and was in place when the intent was requested.

A submission row is admitted only when it matches an authorized release intent's ID, publisher, package, epoch and ordinal exactly. Intent admission, submission admission, release insertion and queue selection share the current-grant predicate. After signing, the grant must have existed when the intent was authorized. A workflow must also retain the exact grant recorded on the intent. Reissuing a grant permits new authorizations and leaves prior approvals ineligible.

Forced RLS serializes final release insertion against authority changes and checks the grant again with a fresh PostgreSQL snapshot. When revocation commits first, insertion is denied even after review. When insertion takes the lock first, revocation waits for that transaction to finish. Publication requires read-committed isolation.

The collector obtains the binding administrator’s numeric GitHub account from the database. It checks that account's current administration and reads the exact commit through the same read-only installation token scoped to the bound repository. The collector reads source only after GitHub confirms administration. An absent account, refusal or unavailable forge leaves the intent pending. The original administrator can confirm an older binding through the same binding operation for the exact repository, branch and subdirectory.

The collector records the numeric GitHub owner and App installation with the frozen intent. After reviewer approval, the collector obtains a one-minute verification claim for that intent, checks the same repository, owner, installation and administrator, and verifies that the configured branch still reaches the signed commit. It records a successful check only for the current claim and exact source identity. The publication worker has no GitHub credential. Forced RLS requires a check started after approval and verified within the preceding two minutes, plus the current binding and publisher grant. A removed installation, transferred or deleted repository, inaccessible commit, revoked grant or unavailable GitHub leaves publication pending.

Existing published versions remain available after the migration. An unpublished frozen receipt without recorded GitHub ownership and installation evidence asks the publisher to request and sign a new release against the current binding.

```mermaid
sequenceDiagram
    actor Publisher
    participant Site as Website or CLI
    participant API as Registry API
    participant GitHub
    participant Scan as Scan agent
    actor Reviewer
    Publisher->>Site: package + commit hash
    Site->>API: release intent
    API->>API: grant active? commit on bound branch?
    API-->>Publisher: one-use challenge
    Publisher->>API: WebAuthn-signed intent
    API->>GitHub: fetch exact commit (GitHub App, read-only, repository ID)
    GitHub-->>API: source
    API->>API: validate, canonicalize, freeze digest in private store
    API->>Scan: frozen source only
    Scan-->>API: accepted or findings
    Reviewer->>API: approve version + digest
    API->>API: recheck binding and grant, publish to catalog
```

The Osprey collector accepts only configured forge API endpoints and stable repository IDs; no arbitrary clone URLs or client-controlled redirect destinations. Bound redirects, downloads, decompression, paths and Git objects; reject symlinks/submodules/LFS substitution per the existing source contract and deny internal/metadata-network access. Builders receive no Supabase credentials, GitHub tokens, edge secrets or signing keys; network-denied disposable execution reads only assigned CAS inputs. No publisher code runs in the API.

All CAS and quarantine buckets are private. Browser/user roles have no INSERT/UPDATE/DELETE, list or signed-upload privileges. A dedicated storage writer can only create the exact job/digest object with overwrite/upsert denied; existing objects are verified and reused, never replaced. Public reads are an explicit published-object projection through the API/CDN; private intents, quarantined source, raw provider responses and credentials never share that projection. Digest verification and retained independent replicas protect against storage administrators or corruption; Storage RLS alone cannot make objects immutable to an administrator.

Once the canonical source digest is frozen, the publication worker submits that frozen source to the NAP security-scan agent [PACKAGE-SECURITY-SCAN]. The agent receives the source only: no Supabase credentials, GitHub tokens, signing keys or mutation authority. A rejection ends the publication job without activating a release and appends the rejection record; a malformed, failed or timed-out scan leaves the job unpublished and retryable without recording a rejection.

The approval endpoint is `POST /v1/reviews/{submissionId}/{digest}/approve`.
It accepts an empty body, the same-origin session cookie and the session's CSRF
token. The service revalidates the provider identity and asks PostgreSQL to
record the decision. Success returns 204 only after the insert commits.

An accepted scan allows a registry release reviewer to approve the exact pending version under [PACKAGE-SECURITY-SCAN-APPROVAL]. The catalog and every digest-addressed read require that approval and signed eligibility.

## Release and recovery gates `[PACKAGE-HOSTED-RELEASE]`

Pin external actions referenced in repository workflows and composite actions to full upstream commit SHAs. Pin supplemental Osprey native host sources and the browser WASI shim to the release commit and verify their SHA-256 digests before accepting a fresh or cached installation. Verify the installed Osprey compiler, runtime archives and package source paths and bytes against a platform-specific digest before reusing a toolchain cache. Reject unexpected files and links. Verify downloaded WASI sysroot and Wasmtime archive bytes against reviewed SHA-256 pins before extraction.

Build a native Osprey API container and static WASM artifact from one reviewed commit, with immutable image/artifact digests and a manifest binding compiler, policy, schema, frontend, API and tests. Deploy the identical artifacts to production, the only environment, with pinned secret versions; a test environment, if one is ever needed, is an exact paused copy of production. Runtime secrets are in Secret Manager and Supabase's provider configuration; deployment uses short-lived federated CI identity with separate deploy/migration/runtime permissions. No secrets enter an image, build argument, log or frontend.

Both operator and workflow image rollouts must update a provisioned scanner job to the same immutable image digest before updating the API. A missing scanner configuration or failed job update stops the rollout. Bind the digest to the build that pushed the reviewed commit. The workflow reads BuildKit’s exporter metadata; the operator reads the successful Cloud Build result for the exact requested image. Both paths and Terraform require the environment’s exact Artifact Registry API image path. A commit-looking tag cannot authorize reuse. Pin the Cloud Build builder image by digest.

The release dispatch must bind the workflow to the same main commit used for migration. Watch only the run returned by that dispatch and fail if its identity is unavailable.

Both Pages release paths must install the publisher and its transitive dependencies from the reviewed integrity lockfile with install scripts disabled. The operator must build with a freshly verified release compiler.

Both operator and workflow Pages uploads must verify the singular hostname preserves the release path and query in its permanent redirect. Fetch the canonical homepage, upload page, JavaScript, CSS and WASM over HTTPS and compare their bytes with the uploaded archive before reporting success.

Standalone production smoke checks use read-only requests and existing service metadata. They must fail when the public catalog returns an error. They must never provision resources, change IAM, link billing or run migrations.

Dispatch application image builds and migrations under separate explicit Cloud Build identities with separate private source buckets. Compile the migration executable under the image builder. The privileged migration job applies the schema, then reads PostgreSQL catalog metadata to check forced RLS, policy roles and commands, and the installed identity predicates. Both steps use the exact migrator repository and digest from the successful build receipt, verify TLS and use the same numeric owner-secret version. A failed check blocks the API rollout. Grant image write access on the release repository only. Reject a missing or unexpected account or bucket before submitting either build. Resolve the unique named project within the configured Supabase organization and its pooler through the management API before any owner connection. Resolve one numeric owner-secret version per database operation and use it for migration and login provisioning. Submit the migration configuration from the same committed archive as its source. Run the database migration under a dedicated Cloud Build service account with read access to the private migration source bucket and the owner secret. Remove the legacy direct owner-secret grant from the default Compute account before submitting a migration. Failure to inspect or remove that grant stops the deployment.

Inject the migration owner password only into the schema application process and the operator’s restricted-login provisioning connections. Compile the migration tool before injecting the password. Treat an absent or unreadable credential map as a deployment failure.

After applying a migration, compare the live registry table names against the reviewed schema and require RLS to be enabled and forced on each table. Missing tables, unexpected tables or disabled protections fail deployment.

Migrations are reviewed explicit operations before traffic, never image build or app startup. Apply additive schema/policy changes, run positive and negative RLS tests as actual runtime roles, verify policy/grant/default-privilege drift, then deploy a compatible no-traffic revision. The candidate smoke-test route MUST retain the edge Worker, WAF/edge authentication and an operator-only restriction; prove the selected revision is reached without reopening a public run.app/tag URL. Missing safe candidate routing blocks promotion. Promotion uses a saved previous image/revision and frontend digest. Rollback changes traffic/artifacts only; do not roll back nonce consumption, revocations, signed status, audit history or ownership epochs. Incompatible migrations freeze writes and require forward repair.

Every deployment/publishing job, including frontend-only and manual redeploy, MUST depend on an unconditional fresh `audit` job for its exact source SHA and `make audit`. Network/scanner failure fails deployment. Preserve existing required checks, coverage floors and Dependabot staging; add release gates without weakening them. The temporary local-only registry-test arrangement in the package-manager plan ends before hosted deployment, not after public launch.

Keep off-provider encrypted database backups/PITR and separately backed-up CAS, ownership/proof history, configuration and trust metadata. Define and measure an initial RPO of at most five minutes for acknowledged ownership/nonce/audit state and RTO of at most four hours. Recovery cannot reopen writes until restored state is reconciled with the independent signed log and all acknowledged security events; when reconciliation is impossible, keep writes frozen. Existing immutable public reads can continue only within the client's trust/freshness rules. Restore stable principal IDs using logged verified binding/recovery proofs, never email matching. Exercise project loss, leaked credentials, compromised origin and interrupted publication before launch.

Operate authenticated notification delivery for invitations, owner/credential changes and recovery holds, with SPF/DKIM/DMARC for email, delivery-failure alerts and a separate credential-authenticated account inbox. Delivery is not ownership proof. Define retention/access/deletion handling for private profile/session/notification data before enrollment; public audit history contains stable opaque IDs and commitments, never emails/provider subjects/IPs or raw private evidence, consistent with the Registry Trust and Discovery spec. Delete or minimize private PII without deleting security history or recycling ownership IDs.

## Conformance `[PACKAGE-HOSTED-CONFORMANCE]`

Every row below requires a named Osprey test, positive control, retained result at the exact deployment SHA and unchanged-state assertions for rejected writes. Database tests MUST connect as the production runtime roles and also probe direct Supabase endpoints with public keys/user tokens; running everything as a migrator is invalid evidence.

| Area | Required adversarial evidence |
| --- | --- |
| Origin | Edge succeeds; run.app, revision URL, Host/X-Edge-Host spoof, another CF zone, missing/duplicate/wrong secret and direct OPTIONS cannot access application routes; production missing-secret startup fails |
| Authentication | GitHub login/refresh/logout succeeds; state/PKCE replay, wrong issuer/audience/key/algorithm, expired JWT, revoked session, cross-environment callback, CSRF and open redirect fail |
| Identity | GitHub rename/email collision/recycled handle and Supabase auto-link do not inherit authority or private reads; unapproved link/recovery cannot use existing signing credentials |
| Tenant isolation | A/B orgs plus outsider: enumerate every read/write/join/view/function/storage path; guessed IDs, new-row tenant substitution, cross-scope foreign keys and role mass assignment fail |
| Grants | Unscoped/personal ownership, reserved-name claim and GitHub-org impersonation fail; org custodians and the single package admin need explicit publishing grants; publishers cannot delegate/administer or publish a sibling; invitation role ceilings enforced |
| Lifecycle | Removed member retains a valid JWT and queued job but loses private access/writes; a second package admin, revoked-admin membership, custodian takeover, simultaneous handovers, pre-signed yanks, expired invitations and credential revocation races fail atomically; recovery quorum/notifications/holds proven |
| Pooling/RLS | Alternate A/B/anonymous requests on the same pool connection after success/error/cancel/rollback; no identity leak; missing context/transaction errors; role cannot elevate, alter policies or exploit definer/default grants |
| Security scan | `accepted` still runs every other gate; a rejection publishes nothing and records exactly one rejection against the publisher; malformed, timed-out or unavailable scans publish nothing and record no rejection; a rejection applies no strike or warning [PACKAGE-SECURITY-SCAN] |
| Publication | Happy path produces exactly one verified release; replay, stale epochs, forged workflow, missing WebAuthn quorum, changed commit/challenge, upload bypass, forged job/result and concurrent finalizations fail |
| Forge/storage | Bad webhook signature/replay, uninstall/transfer with delayed webhook, SSRF/redirects, archive bombs/path escape, overwrite/upsert/list/sign-upload and quarantined-source reads fail |
| Browser/cache | Hostile prose cannot execute or read cookies; user A's authenticated response never reaches B/anonymous through CDN; public download verifies digest; status freshness/revocation survives cache |
| Operations | Exact-SHA audit failure blocks every deploy; failed migration/canary cannot promote; rollback preserves security history; measured project-loss restore meets RPO/RTO and prevents nonce reuse |

Public writes remain disabled until all of this specification and the applicable Registry Trust and Discovery conformance suite pass, the rollout rehearsal succeeds and an independent review closes every critical/high finding. No authenticated “temporary upload” path may bypass these gates.
