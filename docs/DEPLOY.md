# Deploy: the core `@osprey` account

How to set up the organization and the person that release the core `@osprey` packages on <https://packages.ospreylang.dev>.

**One way in.** A package version is released by a signed intent for a commit in the package's bound GitHub repository; the registry fetches that commit itself ([`[PACKAGE-HOSTED-PUBLISH-FLOW]`](specs/ecosystem/PackageRegistryDeploymentAndOwnership.md#releasing-from-a-github-repository-package-hosted-publish-flow)). No operator seeds a package.

✅ = built and tested on the branch, live after the next release from `main`. 🚧 = not built yet; the step cannot be done until it is.

## 1. The user

- [ ] ✅ Open `/register/` and choose **Continue with GitHub**, using the GitHub account that will keep `@osprey`. The first sign-in creates the registry account.
- [ ] ✅ Enrol a passkey on that account: `/publishers/mine/` → **Sign-in passkey** → **Add a passkey for sign-in**. It becomes the default sign-in; the publisher console enrols the separate signing passkey that signs every release.

## 2. The organization

Do this before the site is announced: a handle goes to the first account that asks for it.

- [ ] ✅ Create the organization with handle `osprey`. The signed-in user becomes its custodian.
  - API: `POST /v1/organizations` with `{"handle":"osprey","name":"Osprey"}` → `{"id"}`
  - Website: `/publishers/new/`.

## 3. The packages

- [ ] ✅ Create each core package in the organization. Its creator is the package's administrator and holds `publish-release`.
  - API: `POST /v1/organizations/{id}/packages` with `{"name":"json"}` → `{"id"}`
  - Website: `/publishers/osprey/packages/new/`.
- [ ] ✅ Create the registry's GitHub App, once, at <https://github.com/organizations/Nimblesite/settings/apps/new>:
  - **GitHub App name** `Osprey Packages` (the slug GitHub derives, shown later at `github.com/apps/<slug>`, is what the package editor links to); **Homepage URL** `https://packages.ospreylang.dev`.
  - **Callback URL** empty; leave **Request user authorization (OAuth) during installation** off. Signing in uses the separate OAuth app; this App never acts for a person.
  - **Webhook**: untick **Active**.
  - **Repository permissions**: **Contents → Read-only**, **Metadata → Read-only** (forced). Every other permission stays **No access**; no organization or account permissions.
  - **Where can this GitHub App be installed?** **Any account**, so every publisher installs it on their own repositories.
  - Create it, then on its page note the **App ID** and the slug in the public link, and **Generate a private key** (a `.pem` download).
  - **Install App** → `Nimblesite` → **Only select repositories** → `osprey`. No installation ID is configured: the registry asks GitHub which installation holds each repository.
- [ ] ✅ Give the registry the App, from a clean `main` checkout:
  - `FORGE_APP_PEM=~/Downloads/<slug>.<date>.private-key.pem make deploy STEP=forge` imports the key into Cloud KMS and prints its version. Then delete the `.pem`; nothing else keeps it.
  - `src/manager/ops/deploy.env`: `TF_VAR_forge_app_id=<App ID>`, `TF_VAR_forge_app_slug=<slug>`, `TF_VAR_forge_key_version=<version>`.
  - `make deploy STEP=infra` opens the forge for the API and the collector. Check: the package editor lists `Nimblesite/osprey` under the repository picker.
- [ ] ✅ Bind each package to its source in its editor, `/packages/@osprey/<name>/settings/`: pick `Nimblesite/osprey` (or `Nimblesite/osprey-native` for `@osprey/native`), the release branch **`main`** (the repository's default; never `history`, which is kept for historical reasons only) and the package directory. You must administer the repository on GitHub.

## 4. The scanner and the reviewer

- [ ] ✅ Turn on the release worker. Until the NAP scanner works (#31), add `{"mode":"manual-review"}` as a new version of the `osprey-registry-production-scan-agent` Secret Manager secret, set `TF_VAR_scan_agent_secret_version=<that version>` in `deploy.env`, then `make deploy STEP=infra` and `make deploy STEP=database`. Reviewers then approve without an agent verdict [PACKAGE-SECURITY-SCAN-MANUAL]. For the NAP scanner, the version instead holds `configId`, `agentRevision` and `apiKey`: [ops README](../src/manager/ops/README.md).

- [ ] ✅ Make the user a release reviewer. Owning a package grants no review authority; only the database owner appoints one, from a clean `main`, after the user's first sign-in:
  - `REVIEWER_GITHUB_ID=$(gh api users/<login> --jq .id) make deploy STEP=reviewer`

- [ ] ✅ Seat @osprey's publication principals for GitHub Actions releases `[PACKAGE-HOSTED-PUBLISH-CI-COSIGN]` / `[PACKAGE-HOSTED-PUBLISH-CI-EXTRA-SECURITY]`. A seated `@osprey` roster member must sign every `@osprey/*` workflow grant; there are three seats, and only the database owner fills them, from a clean `main` (per-release passkey cosigning behind `osprey-extra-security` is currently off):
  - `ROSTER_GITHUB_ID=$(gh api users/<login> --jq .id) ROSTER_SLOT=1 make deploy STEP=roster`

## 5. Release

- [ ] ✅ On `/packages/@osprey/<name>/release/`, name a commit, tag or branch, check the exact commit shown, and sign with the passkey. The registry fetches, freezes and scans that commit.
- [ ] ✅ Approve the scanned version on its receipt. The catalog then lists it.

### GitHub Actions publishing

The [production acceptance run](https://github.com/Nimblesite/osprey-packages/issues/95) starts in the package's bound repository after the signed publishing client is available and the registry supports workflow intents. Merge a dedicated release workflow through the repository's protected branch. In the package editor, a package admin then signs a grant for the exact workflow path, ref and environment. For `@osprey`, that admin must also be on the publication roster.

For `Nimblesite/osprey-native`, save the following as `.github/workflows/registry-release.yml`. Replace `PUBLISHED_ACTION_COMMIT_SHA` with the full commit of the published package-manager release. The production grant names `refs/heads/main` and `registry-release`. Set `breaking: 'true'` only when starting a new compatibility epoch.

```yaml
name: Publish Native to Osprey Packages

on:
  workflow_dispatch:

permissions: {}

concurrency:
  group: registry-release-native
  cancel-in-progress: false

jobs:
  publish:
    if: github.ref == 'refs/heads/main' && github.repository_id == '1476193690'
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    environment: registry-release
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7
        with:
          persist-credentials: false
      - uses: Nimblesite/osprey-packages/.github/actions/release@PUBLISHED_ACTION_COMMIT_SHA
        with:
          project: src/osprey/packages/native
```

The action records the version, receipt link and `/approvals/` link in the run summary. An `@osprey` release then publishes by itself once the registry has collected and scanned it, with no cosignature and no approval while `osprey-extra-security` is off `[PACKAGE-HOSTED-PUBLISH-CI-EXTRA-SECURITY]`. For any other publisher, an appointed reviewer approves the exact version on `/approvals/` (supporting **Approve all**). Confirm publication with a fresh client fetch.

`Nimblesite/perception` can use the same workflow path and the `registry-release` environment, which admits only `main`. Use a separate signed registry grant for `@osprey/osc` and `@osprey/synth`, both with repository ID `1474208454` and ref `refs/heads/main`. The following caller publishes one package per dispatch. Use the full commit of the published package-manager release for the action pin.

```yaml
name: Publish Perception package to Osprey Packages

on:
  workflow_dispatch:
    inputs:
      package:
        description: Package to publish
        type: choice
        required: true
        options: [osc, synth]

permissions: {}

concurrency:
  group: registry-release-perception-${{ inputs.package }}
  cancel-in-progress: false

jobs:
  publish:
    if: github.ref == 'refs/heads/main' && github.repository_id == '1474208454' && (inputs.package == 'osc' || inputs.package == 'synth')
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    environment: registry-release
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7
        with:
          persist-credentials: false
      - uses: Nimblesite/osprey-packages/.github/actions/release@PUBLISHED_ACTION_COMMIT_SHA
        with:
          project: src/${{ inputs.package }}
```

For the core packages bound to `Nimblesite/osprey` (`src/osprey/packages/*`), use `.github/workflows/publish-packages.yml` with repository ID `1000493053`, `max-parallel: 1`, and the `registry-release` environment restricted to `main`. Each package must be registered under `@osprey` (lowercase hyphenated name, no underscores), bound to `Nimblesite/osprey` on `main`, and granted for `.github/workflows/publish-packages.yml`, `refs/heads/main`, and `registry-release` (one passkey tap grants all packages bound to the same repository).

## 6. Check

- [ ] `curl https://packages-api.ospreylang.dev/v1/packages` lists `@osprey/<name>`.
- [ ] `osprey-pkg lock` then `osprey-pkg fetch` in a fresh project that depends on it.

Deploying the registry itself: [ops README](../src/manager/ops/README.md).
