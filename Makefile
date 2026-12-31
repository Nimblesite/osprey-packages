# The Osprey package manager [REPO-SPLIT] builds with the compiler and runtimes from a pinned release.
# `make help` lists the public targets; `_` targets are internal.
BIN ?= target/osprey/osprey
OSPREY = $(abspath $(BIN))
OSPREY_RELEASE_PINS = scripts/packages/osprey-release-pins.tsv
TOOLCHAIN = target/osprey/.release
MKDIR = mkdir -p

.PHONY: help _toolchain build ci audit
## help: List this repository's targets.
help:
	@grep -h -E '^## ' Makefile | sed 's/^## //'

## audit: Audit the locked browser harness dependencies against the npm advisory registry.
audit:
	npm audit --package-lock-only --prefix scripts --audit-level low

# _toolchain: Lay the released Osprey toolchain pinned in scripts/osprey-toolchain.sh into target/osprey.
_toolchain: $(TOOLCHAIN)
.PHONY: _check_toolchain_cache
$(TOOLCHAIN): scripts/osprey-toolchain.sh _check_toolchain_cache
	scripts/osprey-toolchain.sh

REGISTRY_CLIENT_SOURCES = $(shell find src/manager -type f -not -path '*/.osprey/*' \( -name '*.osp' -o -name '*.ospml' -o -name 'osprey.toml' \))
target/osprey-pkg: $(TOOLCHAIN) $(REGISTRY_CLIENT_SOURCES)
	$(OSPREY) build src/manager/cli --memory=$(CLI_MEMORY) --quiet --warnings-as-errors -o $@
target/osprey-registry: $(TOOLCHAIN) $(REGISTRY_CLIENT_SOURCES)
	$(OSPREY) build src/manager/api --memory=$(API_MEMORY) --quiet --warnings-as-errors -o $@
target/package-workspace.wasm: $(TOOLCHAIN) $(REGISTRY_CLIENT_SOURCES) $(OSPREY_RELEASE_PINS) | _registry-editor-inputs
	$(OSPREY) build src/manager/web/editor --target=wasm32 --memory=$(WASM_MEMORY) --quiet --warnings-as-errors -o $@

## build: The package client, the folder-registry server and the editor WASM.
build: target/osprey-pkg target/osprey-registry target/package-workspace.wasm

.PHONY: _registry-package-sources _registry-editor-inputs _registry-core-inputs
_registry-package-sources: target/osprey-pkg
	scripts/packages/with-registry.sh scripts/packages/stage-local-registry.sh target/osprey-pkg target/osprey-packages sources

_registry-editor-inputs: _registry-package-sources
	@for package in native graphics json vscode uitest; do \
	  test -d "target/osprey-packages/$$package/src" || { echo "Missing approved registry pin for @osprey/$$package" >&2; exit 1; }; \
	done

_registry-core-inputs: _registry-package-sources
	@for package in native; do \
	  test -f "target/osprey-packages/$$package/osprey.toml" || { echo "Missing approved registry pin for @osprey/$$package" >&2; exit 1; }; \
	done

## canary: What ospreylang's CI runs from this repository's main with its own compiler
##         (make canary BIN=<compiler>) [REPO-SPLIT-CANARY]: fixtures and schema, the package
##         frontend, and the consumer flow against sample-registry. Windows runs the frontend only:
##         the fixture and registry tree walks shell out to POSIX `find`.
.PHONY: canary
canary: export OSPREY_E2E_COMPILER = $(OSPREY)
canary: export OSPREY_E2E_MEMORY = $(CLI_MEMORY)
canary: $(TOOLCHAIN)
	$(if $(filter Windows_NT,$(OS)),,$(OSPREY) test src/manager/core/fixture-check --memory=$(CLI_MEMORY))
	$(OSPREY) test src/manager/cli/tests --memory=$(CLI_MEMORY)
	$(if $(filter Windows_NT,$(OS)),@echo "canary: fixture-check and e2e not run on Windows: the package tree walk needs POSIX find",OSPREY_E2E_PORT=$(E2E_PORT) $(OSPREY) test src/manager/cli/e2e --memory=$(CLI_MEMORY))

## ci: Every check this host can run: each suite once, under its app's memory strategy, with coverage, the hashing and
##     website checks, then the per-project coverage gate (scripts/coverage-thresholds.json).
ci: build _lint
	rm -rf target/coverage
	$(MAKE) _test_registry REGISTRY_COVERAGE=target/coverage
	$(MAKE) _registry-integration-check REGISTRY_COVERAGE=target/coverage
	$(MAKE) _release-proofs
	node scripts/coverage.mjs . target/coverage/*.json

# _release-proofs: Check release byte predicates from emitted LLVM IR with Osprey IR-to-Lean.
.PHONY: _release-proofs
_release-proofs: $(TOOLCHAIN)
	nice scripts/packages/prove-release-bytes.sh $(CURDIR)/scripts/proof-guard.sh --audit _release-proofs ReleaseIR

# _proof-guard: Plant fake proofs and require the auditor behind _release-proofs to refuse each ([PROOF-GUARD]).
.PHONY: _proof-guard
_proof-guard: $(TOOLCHAIN)
	cd $(dir $(OSPREY))proof-tools/lean-model && nice $(CURDIR)/scripts/proof-guard/audit.test.sh && $(CURDIR)/scripts/proof-guard.sh --audit _proof-guard

# _hunt: KLEE symbolic execution from every shipped program entry, each under its app's memory
#        strategy: the client (CLI_MEMORY), the folder registry and the hosted API (API_MEMORY). Each
#        crash it finds is replayed natively; a reproduced crash or a compile failure exits 1. Reports
#        land in target/hunt/<program>.
HUNT_PROGRAMS = cli:$(CLI_MEMORY) api:$(API_MEMORY) api/hosted:$(API_MEMORY) api/scan:$(API_MEMORY) api/collect:$(API_MEMORY)
.PHONY: _hunt
_hunt: $(TOOLCHAIN)
	set -e; for entry in $(HUNT_PROGRAMS); do p=$${entry%%:*}; memory=$${entry##*:}; \
	  nice $(OSPREY) hunt src/manager/$$p --memory=$$memory --max-time 120 --input-bytes 8 --quiet \
	    --out target/hunt/$$(echo $$p | tr / -); \
	done

# One project's analysis, run once: --warnings-as-errors runs the redundant-annotation analyser too, so
# any diagnostic it prints, or any warning it fails on, fails.
LINT_PROJECT = out=$$(nice "$$0" "$$1" --check --warnings-as-errors --quiet 2>&1) && [ -z "$$out" ] || { printf "%s\n%s\n" "$$1" "$$out"; exit 1; }
# _lint: The analysis gate, phase 1: every project is free of any diagnostic (@demo/report and the e2e consumer
#        only resolve against a running registry, so the e2e suite builds them), every source is
#        osprey-fmt clean, duplication stays under .deslop.toml's threshold (scripts/deslop.sh), and the API
#        image context holds every file its Dockerfile copies.
LINT_JOBS ?= $(shell getconf _NPROCESSORS_ONLN 2>/dev/null || echo 2)
LINT_PROJECTS = $(sort $(dir $(shell find src/manager -name osprey.toml -not -path '*/.osprey/*' -not -path '*/@demo/report/*' -not -path '*/e2e/consumer/*')))
.PHONY: _lint
_lint: $(TOOLCHAIN) _registry-editor-inputs
	printf '%s\n' $(LINT_PROJECTS) | xargs -P $(LINT_JOBS) -n 1 sh -c '$(LINT_PROJECT)' $(OSPREY)
	$(OSPREY) fmt --check src/manager
	scripts/proof-guard.sh
	scripts/hollow-assertions.sh
	scripts/proof-guard.test.sh
	scripts/hollow-assertions.test.sh
	bash scripts/release/tag-release.test.sh
	scripts/packages/check-builtin-inventory.sh $(OSPREY)
	nice scripts/deslop.sh
	$(MAKE) --no-print-directory _registry-hosted-context-check

# _package-hashing: The package hash rotates machine words with no allocation (the emitted IR of
#                  bytes.osp, sha256.osp and policy.osp). Expect every unittest to pass.
.PHONY: _package-hashing
_package-hashing: $(TOOLCHAIN)
	OSPREY_COMPILER=$(OSPREY) python3 scripts/packages/test-package-sha256.py

# Osprey package system (src/manager/), in three groups CI runs in parallel: _test_cli (the client,
# core and e2e suites, the native regressions and allocation-free hashing), _test_api and _test_web.
# _test_registry runs all three in order. One process runs every suite from the
# src/manager/core/tests project with core, host and CLI sources assembled together,
# because `osprey test` compiles suites in isolation and cannot import them.
# src/manager/core/fixture-check runs first and fails fast: every fixture is data,
# parses strictly, cites a defined spec section and is indexed, every typed
# fixture value is schema-valid and canonically ordered, and every registry
# source cites only defined sections. src/manager/core/tests also runs the TOML
# parser, manifest-rule and SAT resolver suites. src/manager/cli/e2e runs last: it starts the
# server over src/manager/cli/e2e/sample-registry on a random loopback port, compares every
# endpoint with the pure router, fetches every release, and builds and runs a
# consumer project against the fetched sources. Each suite runs once, under the memory strategy of the
# app it tests; the TAP runner propagates failed checks.
#
# One memory strategy per app: the one its shipped binary is built with. Ownership is not an option at
# the pinned toolchain: it rejects the CLI (847 values need a second owner), both APIs (345 and 357)
# and even the compiler-generated helpers of the WASM apps.
#   CLI_MEMORY  = gc   osprey-pkg is a short-lived process that exits long before collection matters.
#   API_MEMORY  = arc  the registry API (folder and hosted) is a long-running server on 512 MiB Cloud
#                      Run: deterministic frees keep its memory flat, with no collector pauses.
#   WASM_MEMORY = arc  the website and the VS Code workspace are WASM, and ARC is the only managed WASM
#                      runtime the toolchain ships.
CLI_MEMORY = gc
API_MEMORY = arc
WASM_MEMORY = arc
# REGISTRY_COVERAGE=<dir> writes each suite's line coverage to <dir>/<suite>.json, which
# scripts/coverage.mjs gates against scripts/coverage-thresholds.json.
REGISTRY_COVERAGE ?=
registry_coverage = $(if $(REGISTRY_COVERAGE),--coverage-json $(REGISTRY_COVERAGE)/$(1).json)
# Every suite must report exactly the tests scripts/packages/suite-tests.tsv says it holds.
SUITE = scripts/packages/run-suite.sh $(OSPREY)
.PHONY: _test_registry _test_cli _test_core _test_api _test_web
_test_registry: _test_cli _test_core _test_api _test_web
# A random e2e server port below the Linux ephemeral range, so concurrent runs in one tree never collide.
E2E_PORT = $(shell od -An -N2 -tu2 /dev/urandom | awk 'NF {print 20000 + $$1 % 12000}')
_test_cli _test_core _test_api _test_web: export OSPREY_E2E_COMPILER = $(OSPREY)
_test_cli _test_core _test_api _test_web: export OSPREY_E2E_MEMORY = $(CLI_MEMORY)
_test_cli:
	$(if $(REGISTRY_COVERAGE),mkdir -p $(REGISTRY_COVERAGE))
	@echo "==> One-shot job wrapper (log lines pass through, final status decides)..."
	scripts/packages/test-registry-scan-once.sh
	@echo "==> Registry fixture and schema validation (fail-fast)..."
	$(SUITE) test src/manager/core/fixture-check --memory=$(CLI_MEMORY) $(call registry_coverage,core-fixture-check)
	@echo "==> Registry CLI (package frontend) tests..."
	$(SUITE) test src/manager/cli/tests --memory=$(CLI_MEMORY) $(call registry_coverage,cli-tests)
	@echo "==> Registry end-to-end: server, fetch and consumer build..."
	OSPREY_E2E_PORT=$(E2E_PORT) $(SUITE) test src/manager/cli/e2e --memory=$(CLI_MEMORY) $(call registry_coverage,cli-e2e)
	@echo "==> Native publication and installed-source integrity regressions..."
	OSPREY_PACKAGE_CLIENT="$${OSPREY_PACKAGE_CLIENT:-$(CURDIR)/target/osprey-pkg}" python3 scripts/packages/test-package-publication.py
	OSPREY_PACKAGE_CLIENT="$${OSPREY_PACKAGE_CLIENT:-$(CURDIR)/target/osprey-pkg}" python3 scripts/packages/test-package-interruption.py
	$(MAKE) _package-hashing
_test_core: _registry-core-inputs
	$(if $(REGISTRY_COVERAGE),mkdir -p $(REGISTRY_COVERAGE))
	$(SUITE) test src/manager/core/tests --memory=$(CLI_MEMORY) $(call registry_coverage,core-tests)
_test_api:
	$(if $(REGISTRY_COVERAGE),mkdir -p $(REGISTRY_COVERAGE))
	scripts/packages/sigstore-fixture.sh target/sigstore-fixture >/dev/null
	$(SUITE) test src/manager/api/tests --memory=$(API_MEMORY) $(call registry_coverage,api-tests)
_test_web: _registry-editor-inputs
	$(if $(REGISTRY_COVERAGE),mkdir -p $(REGISTRY_COVERAGE))
	$(SUITE) test src/manager/web --memory=$(WASM_MEMORY) $(call registry_coverage,web)
	$(SUITE) test src/manager/web/editor/tests --memory=$(WASM_MEMORY) $(call registry_coverage,web-editor-tests)

.PHONY: _registry-test registry-serve _registry-serve-sample _registry-blockers
# _registry-test: Run the Osprey package-system suites.
_registry-test: build
	$(MAKE) _test_registry

## registry-serve: Serve the released @osprey packages, published by this client into
##                 target/local-registry, over HTTP on 127.0.0.1:8787. Ctrl-C stops it.
##                 Name it with --registry http://127.0.0.1:8787; the default is the hosted registry.
target/local-registry.stamp: target/osprey-pkg scripts/packages/stage-local-registry.sh $(OSPREY_RELEASE_PINS)
	scripts/packages/with-registry.sh scripts/packages/stage-local-registry.sh target/osprey-pkg target/local-registry
	@touch $@
registry-serve: target/osprey-registry target/local-registry.stamp
	@$(MKDIR) target/local-registry-server
	@printf '{ "root": "%s", "address": "127.0.0.1", "port": 8787 }\n' "$(abspath target/local-registry)" \
	  > target/local-registry-server/registry-server.json
	cd target/local-registry-server && $(abspath target/osprey-registry)

# _registry-serve-sample: Serve src/manager/cli/e2e/sample-registry (the @demo packages the e2e consumer
#                        uses) on 127.0.0.1:8787 (settings in src/manager/api/registry-server.json).
_registry-serve-sample: $(TOOLCHAIN)
	cd src/manager/api && $(OSPREY) . --run

# _registry-blockers: Probe the host capabilities the package-manager plan still needs (argv, exit status,
#                    binary-safe reads, ...). Expected to FAIL until each capability lands; never
#                    part of `test`. A probe turning green is the signal to delete its entry from
#                    src/manager/core/src/capabilities.osp.
_registry-blockers: $(TOOLCHAIN)
	@echo "==> Registry blocked-capability probes (expected red until each lands)..."
	$(OSPREY) src/manager/core/blockers --run

REGISTRY_WEB = src/manager/web
REGISTRY_TERRAFORM = src/manager/ops/terraform
# DataProviderMigrate compiled ahead of time (native AOT) from one pinned source revision: the last
# release predates private-schema support, the function inspector fix (#138) and predicates added
# to existing tables keeping their parentheses (#144). The build needs the .NET SDK; running it needs nothing.
REGISTRY_MIGRATOR_REV = 12a147c9a1a9e85320488682a96d15eed578fc65
REGISTRY_MIGRATOR_SHA256 = b867cf8d5c560d3919feaa7e944018313b1752ff7dbcdf1fdcd411eda0b3af68
REGISTRY_MIGRATOR_RID := $(subst darwin,osx,$(shell uname -s | tr A-Z a-z))-$(subst x86_64,x64,$(subst aarch64,arm64,$(shell uname -m)))
REGISTRY_MIGRATOR_DIR = target/registry-tools/$(REGISTRY_MIGRATOR_REV)-$(REGISTRY_MIGRATOR_RID)
REGISTRY_MIGRATOR = $(REGISTRY_MIGRATOR_DIR)/bin/DataProviderMigrate

.PHONY: _registry-migration-tool _registry-migration-check
# _registry-migration-tool: Compile the pinned DataProvider migration CLI to a native binary under target/registry-tools.
_registry-migration-tool: $(REGISTRY_MIGRATOR)
	@echo "$(abspath $(REGISTRY_MIGRATOR))"

$(REGISTRY_MIGRATOR):
	@set -eu; mkdir -p $(REGISTRY_MIGRATOR_DIR)/src; archive="$(REGISTRY_MIGRATOR_DIR)/source.tgz"; \
	  curl -fsSL --retry 2 --max-time 120 -o "$$archive" "https://codeload.github.com/Nimblesite/DataProvider/tar.gz/$(REGISTRY_MIGRATOR_REV)"; \
	  echo "$(REGISTRY_MIGRATOR_SHA256)  $$archive" | shasum -a 256 -c - >/dev/null; \
	  tar -xzf "$$archive" --strip-components=1 -C $(REGISTRY_MIGRATOR_DIR)/src; \
	  dotnet publish $(REGISTRY_MIGRATOR_DIR)/src/Migration/DataProviderMigrate -c Release -f net10.0 \
	    -r $(REGISTRY_MIGRATOR_RID) -p:PublishAot=true -o "$(abspath $(REGISTRY_MIGRATOR_DIR))/bin" >/dev/null; \
	  test -x "$@"

# _registry-migration-check: Apply the registry schema twice on disposable socket-only PostgreSQL.
_registry-migration-check: $(REGISTRY_MIGRATOR) target/osprey-pkg
	$(MAKE) _registry-migration-verify

# The schema production already runs: this commit's schema must upgrade it to exactly what a fresh
# migration creates [PACKAGE-OWNERSHIP-RLS].
REGISTRY_MIGRATION_BASE ?= origin/main

.PHONY: _registry-migration-context
_registry-migration-context:
	@echo src/manager/ops/supabase/migrations/schema.yaml src/manager/ops/supabase/supabase-root-2021.crt \
	  src/manager/ops/cloudbuild-migrate.yaml scripts/packages/registry-table-inventory.sql scripts/packages/check-registry-tables.rb

# _registry-live-tests-build: Build the hosted test program without running a test; the verify targets below reuse it.
.PHONY: _registry-live-tests-build
_registry-live-tests-build _registry-live-db-verify _registry-migration-verify: export OSPREY_TEST_CACHE_DIR = $(abspath target/hosted-tests)
live_coverage = $(call registry_coverage,api-tests-live$(if $(REGISTRY_LIVE_SHARD),-$(REGISTRY_LIVE_SHARD)))
_registry-live-tests-build: $(TOOLCHAIN)
	$(if $(REGISTRY_COVERAGE),mkdir -p $(REGISTRY_COVERAGE))
	$(OSPREY) test src/manager/api/tests/live --memory=$(API_MEMORY) --filter build-only $(live_coverage)
	test -n "$$(ls target/hosted-tests)"

.PHONY: _registry-migration-verify _registry-policy-verify _registry-live-db-verify
_registry-migration-verify _registry-policy-verify _registry-live-db-verify:
	@test -x "$(REGISTRY_MIGRATOR)" && { [ "$@" = _registry-policy-verify ] || { test -x "$(OSPREY)" && test -x target/osprey-pkg; }; }
	@set -eu; pg=$$(pg_config --bindir); \
	  if [ ! -x "$$pg/postgres" ]; then pg=$$(dirname "$$(realpath "$$(command -v postgres)")"); fi; \
	  db=$$(mktemp -d /tmp/osprey-registry.XXXXXX); \
	  cleanup() { if [ -f "$$db/data/postmaster.pid" ]; then "$$pg/pg_ctl" -D "$$db/data" -m fast -w stop; fi; rm -rf "$$db"; }; \
	  trap cleanup EXIT; export PGHOST="$$db" PGPORT=18873 PGUSER=registry_check PGDATABASE=postgres; \
	  "$$pg/initdb" -D "$$db/data" -U "$$PGUSER" --auth-local=trust --auth-host=reject --no-locale >/dev/null; \
	  "$$pg/pg_ctl" -D "$$db/data" -l "$$db/server.log" -o "-k $$db -p $$PGPORT -c listen_addresses=''" -w start; \
	  "$$pg/psql" -X -v ON_ERROR_STOP=1 -c 'CREATE SCHEMA registry'; \
	  migrate() { "$(abspath $(REGISTRY_MIGRATOR))" migrate --allow-destructive --provider postgres --schema "$${2:-src/manager/ops/supabase/migrations/schema.yaml}" --output "Host=$$PGHOST;Port=$$PGPORT;Username=$$PGUSER;Database=$${1:-$$PGDATABASE}"; }; \
	  migrate; \
	  if [ "$@" != _registry-live-db-verify ]; then \
	    migrate >"$$db/replay.log" || { cat "$$db/replay.log"; exit 1; }; cat "$$db/replay.log"; \
	    grep -Fq 'No operations to apply' "$$db/replay.log"; \
	    git show "$(REGISTRY_MIGRATION_BASE):src/manager/ops/supabase/migrations/schema.yaml" > "$$db/base.yaml"; \
	    "$$pg/psql" -Xq -v ON_ERROR_STOP=1 -c 'CREATE DATABASE upgrade'; "$$pg/psql" -Xq -v ON_ERROR_STOP=1 -d upgrade -c 'CREATE SCHEMA registry'; \
	    identities() { "$$pg/psql" -Xq -f src/manager/api/tests/live/session-identity.sql "$$@"; }; \
	    migrate upgrade "$$db/base.yaml" >/dev/null; \
	    identities -d upgrade -v seed_identity_fixture=1; \
	    migrate upgrade >/dev/null; \
	    identities -d upgrade; \
	    identities -v seed_identity_fixture=1; identities; \
	    definitions() { "$$pg/psql" -XAt -v ON_ERROR_STOP=1 -d "$$1" -f scripts/packages/registry-catalog-definitions.sql; }; \
	    definitions "$$PGDATABASE" > "$$db/fresh.txt"; definitions upgrade > "$$db/upgraded.txt"; \
	    diff -u --label fresh --label "upgraded from $(REGISTRY_MIGRATION_BASE)" "$$db/fresh.txt" "$$db/upgraded.txt"; \
	    "$$pg/psql" -XAt -v ON_ERROR_STOP=1 -f scripts/packages/registry-table-inventory.sql > "$$db/tables.jsonl"; \
	    ruby scripts/packages/check-registry-tables.rb < "$$db/tables.jsonl"; \
	    "$$pg/psql" -Xq -f src/manager/api/tests/live/review.sql; \
	    "$$pg/psql" -Xq -d upgrade -v commit_approved_fixture=1 -f src/manager/api/tests/live/review.sql > "$$db/race-fixture.log"; \
	    PATH="$$pg:$$PATH" PGDATABASE=upgrade bash scripts/packages/test-publication-authority-race.sh; \
	  fi; \
	  if [ "$@" != _registry-policy-verify ]; then \
	    node scripts/packages/test-registry-front.mjs; \
	    $(if $(REGISTRY_COVERAGE),mkdir -p $(REGISTRY_COVERAGE);) $(SUITE) test src/manager/api/tests/live --memory=$(API_MEMORY) $(live_coverage); \
	  fi

.PHONY: _registry-integration-check _registry-integration-verify _registry-browser-verify
# _registry-integration-check: Browse a real PostgreSQL-backed hosted API with the packaged website in Chromium.
_registry-integration-check: _registry-website-fixture $(REGISTRY_MIGRATOR) target/osprey-pkg
	$(MAKE) _registry-browser-verify
	REGISTRY_BROWSER_CHECK=1 $(MAKE) _registry-migration-verify

# _registry-integration-verify: Exercise prebuilt Pages and migration artifacts without rebuilding them.
_registry-integration-verify: _registry-browser-verify
	REGISTRY_BROWSER_CHECK=1 $(MAKE) _registry-live-db-verify

_registry-browser-verify:
	node scripts/packages/test-registry-preview.cjs --built-hosted-account

.PHONY: _registry-infra-check
# _registry-infra-check: Validate pinned registry infrastructure without contacting a state backend.
_registry-infra-check: export TF_DATA_DIR = $(CURDIR)/target/registry-infra/data
_registry-infra-check:
	ruby scripts/packages/check-action-pins.rb
	shellcheck -S warning src/manager/ops/deploy.sh src/manager/ops/deploy-supabase.sh scripts/packages/check-website-release.sh scripts/packages/check-registry-logins.sh scripts/packages/test-deploy-main-only.sh scripts/packages/run-with-budget.sh scripts/packages/issue-graph.sh scripts/packages/check-catalog-room.sh scripts/packages/check-edge-revision.sh scripts/packages/test-edge-revision.sh scripts/packages/check-builtin-inventory.sh scripts/packages/test-builtin-inventory.sh
	scripts/packages/test-deploy-main-only.sh
	node scripts/packages/test-edge-worker.mjs
	scripts/packages/test-edge-revision.sh
	scripts/packages/test-builtin-inventory.sh
	node scripts/packages/test-docs-and-diagrams.mjs
	node scripts/packages/test-issue-graph-page.mjs
	terraform -chdir=$(REGISTRY_TERRAFORM) fmt -recursive -check
	terraform -chdir=$(REGISTRY_TERRAFORM) init -backend=false -lockfile=readonly -input=false
	terraform -chdir=$(REGISTRY_TERRAFORM) validate
	terraform -chdir=$(REGISTRY_TERRAFORM) test
	scripts/packages/check-registry-logins.sh

.PHONY: deploy
## deploy: Stand up or converge a hosted environment: Cloudflare → Cloud Run → Supabase (src/manager/ops/README.md).
##         make deploy [STEP=local|supabase|infra|github|database|reviewer|publisher|roster|release|ship|forge|smoke|advance] (production only)
##         STEP=advance runs the collector, then the scanner, once: signed releases move on now, from any branch.
ENV ?= production
STEP ?= all
deploy:
	src/manager/ops/deploy.sh $(ENV) $(STEP)

.PHONY: _registry-hosted-api
REGISTRY_HOSTED_BINARY ?= target/osprey-registry-hosted
# _registry-hosted-api: Compile the native Cloud Run API listener for the current platform.
_registry-hosted-api: $(REGISTRY_HOSTED_BINARY)

$(REGISTRY_HOSTED_BINARY): $(TOOLCHAIN) $(REGISTRY_CLIENT_SOURCES)
	@mkdir -p $(dir $@)
	$(OSPREY) build src/manager/api/hosted --memory=$(API_MEMORY) --quiet --warnings-as-errors -o $@

# Process one quarantined job. An empty queue succeeds without contacting the agent.
.PHONY: registry-scan-once
registry-scan-once: target/osprey-registry-scan
	@REGISTRY_SCAN_BINARY="$(abspath $<)" scripts/packages/registry-scan-once.sh

target/osprey-registry-scan target/osprey-registry-collect: target/osprey-registry-%: $(TOOLCHAIN) $(REGISTRY_CLIENT_SOURCES)
	@mkdir -p $(dir $@)
	$(OSPREY) build src/manager/api/$* --memory=$(API_MEMORY) --quiet --warnings-as-errors -o $@

REGISTRY_HOSTED_IMAGE ?= osprey-registry-hosted:local
REGISTRY_HOSTED_DOCKERFILE = src/manager/ops/Dockerfile
REGISTRY_HOSTED_CONTEXT = Makefile scripts/osprey-toolchain.sh scripts/packages/registry-pool.sh scripts/packages/registry-front.sh scripts/packages/registry-front.cfg scripts/packages/registry-scan-once.sh src/manager/api src/manager/core $(REGISTRY_HOSTED_DOCKERFILE)

.PHONY: _registry-hosted-image _registry-hosted-image-push _registry-hosted-image-check _registry-hosted-context _registry-hosted-context-check
# _registry-hosted-context: Print the paths the API image is built from (deploy.sh's Cloud Build archive).
_registry-hosted-context:
	@echo $(REGISTRY_HOSTED_CONTEXT)

# _registry-hosted-context-check: Every checkout file the API Dockerfile copies is in that archive.
_registry-hosted-context-check:
	node scripts/packages/check-registry-hosted-context.mjs $(REGISTRY_HOSTED_DOCKERFILE) $(REGISTRY_HOSTED_CONTEXT)

# _registry-hosted-image: Build the Cloud Run linux/amd64 image from the checked-out commit.
_registry-hosted-image: registry_image_export = --load
# _registry-hosted-image-push: Push the exact build and record its BuildKit exporter digest.
_registry-hosted-image-push: registry_image_export = --push --metadata-file "$(REGISTRY_HOSTED_METADATA)"
_registry-hosted-image _registry-hosted-image-push:
	@set -eu; mkdir -p target; context=$$(mktemp target/registry-hosted-context.XXXXXX); \
	  trap 'rm -f -- "$$context"' EXIT; revision=$$(git rev-parse HEAD); \
	  git archive --format=tar --output="$$context" "$$revision" $(REGISTRY_HOSTED_CONTEXT); \
	  docker buildx build --platform linux/amd64 $(registry_image_export) --file $(REGISTRY_HOSTED_DOCKERFILE) \
	    --label "org.opencontainers.image.revision=$$revision" --tag "$(REGISTRY_HOSTED_IMAGE)" - < "$$context"

# _registry-hosted-image-check: Smoke-test the Linux image with mounted config and both listener ports.
_registry-hosted-image-check: _registry-hosted-image
	node scripts/packages/check-registry-hosted-image.mjs "$(REGISTRY_HOSTED_IMAGE)"

.PHONY: _registry-website _registry-website-fixture

_registry-website-fixture: export REGISTRY_API_ORIGIN = https://api.example.test
_registry-website-fixture: export REGISTRY_CONTENT_ORIGIN = https://content.example.test

# _registry-website: Compile the registry website to WASM and render its GitHub Pages directory. Pages
#                   serves 404.html for every path it has no file for, so the client-rendered package
#                   and console pages are the fallback for dynamic routes. Pages sets no headers:
#                   each page carries its Content-Security-Policy and referrer policy as <meta>.
# FILMS: the one other origin a page may show media from, and only the package guide does (#277).
FILMS = https://www.ospreylang.dev
WEBSITE_CSP = default-src 'none'; style-src 'self'; img-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' $$origin$${content:+ $$content}; base-uri 'none'; form-action 'self'
_registry-website _registry-website-fixture _registry-website-release: $(TOOLCHAIN)
	@test -f target/osprey/wasi-shim.mjs || { echo 'The pinned Osprey release is missing the WASI shim (Nimblesite/osprey#481).' >&2; exit 1; }
	@mkdir -p target/registry-site-build
	$(OSPREY) build $(REGISTRY_WEB)/site --target=wasm32 --memory=$(WASM_MEMORY) --quiet --warnings-as-errors -o target/registry-site-build/site.wasm
	@set -eu; out=$$(mktemp -d target/registry-site-build/pages.XXXXXX); \
	  trap 'rm -rf "$$out"' EXIT; \
	  render() { printf '%s\n' "$$1" | wasmtime target/registry-site-build/site.wasm; }; \
	  mkdir "$$out/docs"; render docs > "$$out/docs/index.html"; \
	  for page in packages publishing package-manager for-ai issue-graph; do \
	    mkdir "$$out/docs/$$page"; render "docs-$$page" > "$$out/docs/$$page/index.html"; \
	  done; \
	  if [ "$@" = _registry-website-release ]; then \
	    test -f target/issue-graph/graph.svg || { echo "Run make _issue-graph first: the production site needs the issue graph." >&2; exit 1; }; \
	    node scripts/packages/issue-graph-page.mjs "$$out/docs/issue-graph/index.html" target/issue-graph "$$out"; \
	  fi; \
	  render llms-txt > "$$out/llms.txt"; mkdir "$$out/privacy"; render privacy > "$$out/privacy/index.html"; \
	  mkdir "$$out/release"; origin="$${REGISTRY_API_ORIGIN:-}"; content="$${REGISTRY_CONTENT_ORIGIN:-}"; \
	  if [ "$@" = _registry-website-release ] && { [ -z "$$origin" ] || [ -z "$$content" ]; }; then echo "Set REGISTRY_API_ORIGIN and REGISTRY_CONTENT_ORIGIN." >&2; exit 1; fi; \
	  node -e 'const [api, content] = process.argv.slice(1); if (content && (!api || api === content)) process.exit(1); for (const origin of [api, content].filter(Boolean)) { const u = new URL(origin); if (u.protocol !== "https:" || u.origin !== origin || !/^[a-z0-9.-]+$$/.test(u.hostname)) process.exit(1); }' "$$origin" "$$content"; \
	  script=src/manager/web/assets/registry-form.mjs; adapter="form.$$(shasum -a 256 "$$script" | cut -c1-12).mjs"; \
	  cp "$$script" "$$out/$$adapter"; \
	  asset() { file="$$1"; name="$$2.$$(shasum -a 256 "$$file" | cut -c1-12).$$3"; cp "$$file" "$$out/$$name"; echo "$$name"; }; \
	  catalog=$$(asset src/manager/web/assets/registry-catalog.mjs catalog mjs); host=$$(asset target/osprey/wasi-shim.mjs wasi mjs); guest=$$(asset target/registry-site-build/site.wasm site wasm); \
	  cp src/manager/web/assets/registry-docs.mjs src/manager/web/assets/type-diagram.mjs "$$out/"; \
	  printf "%s\n" home "$$origin" "$$catalog" "$$host" "$$guest" "$$content" | wasmtime target/registry-site-build/site.wasm > "$$out/index.html"; \
	  printf "%s\n" hosted-package "$$origin" "$$adapter" "$$catalog" "$$host" "$$guest" "$$content" | wasmtime target/registry-site-build/site.wasm > "$$out/404.html"; \
	  for dir in publishers tags; do mkdir -p "$$out/$$dir"; printf "%s\n" "$$dir" "$$origin" "" "$$catalog" "$$host" "$$guest" "$$content" | wasmtime target/registry-site-build/site.wasm > "$$out/$$dir/index.html"; done; \
	  printf "%s\n" release | wasmtime target/registry-site-build/site.wasm > "$$out/release/index.html"; \
	  for spec in console-publishers:publishers/mine console-new-publisher:publishers/new console-packages:packages/mine console-approvals:approvals; do mode=$${spec%%:*}; dir=$${spec#*:}; mkdir -p "$$out/$$dir"; printf "%s\n" "$$mode" "$$origin" "$$adapter" "$$host" "$$guest" | wasmtime target/registry-site-build/site.wasm > "$$out/$$dir/index.html"; done; \
	  for page in signin register recover; do mkdir "$$out/$$page"; printf "%s\n" "$$page" "$$origin" "$$adapter" | wasmtime target/registry-site-build/site.wasm > "$$out/$$page/index.html"; done; \
	  nav="nav.$$(shasum -a 256 $(REGISTRY_WEB)/assets/registry-nav.mjs | cut -c1-12).mjs"; grep -Fq "src=\"/$$nav\"" "$$out/index.html"; cp $(REGISTRY_WEB)/assets/registry-nav.mjs "$$out/$$nav"; \
	  if grep -rl --include='*.html' 'Bail out!' "$$out"; then echo "The site guest faulted while rendering these pages." >&2; exit 1; fi; \
	  digest=$$(shasum -a 256 $(REGISTRY_WEB)/assets/registry.css | cut -c1-12); \
	  asset="registry.$$digest.css"; grep -Fq "href=\"/$$asset\"" "$$out/index.html"; \
	  cp $(REGISTRY_WEB)/assets/registry.css "$$out/$$asset"; \
	  cp $(REGISTRY_WEB)/assets/registry-mark.svg $(REGISTRY_WEB)/assets/osprey-mark.svg $(REGISTRY_WEB)/assets/favicon.ico "$$out/"; \
	  csp="$(WEBSITE_CSP)"; find "$$out" -name '*.html' -exec sed -i.orig "s@<meta charset=\"utf-8\">@<meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"$$csp\"><meta name=\"referrer\" content=\"no-referrer\">@" {} +; \
	  sed -i.orig "s@img-src 'self';@img-src 'self' $(FILMS); media-src $(FILMS);@" "$$out/docs/packages/index.html"; \
	  find "$$out" -name '*.orig' -delete; \
	  if grep -rL --include='*.html' 'http-equiv="Content-Security-Policy"' "$$out" | grep .; then echo "These pages carry no Content-Security-Policy." >&2; exit 1; fi; \
	  rsync -a --delete "$$out/" $(if $(filter _registry-website-fixture,$@),target/registry-site-build/hosted-fixture,target/registry-site)/

.PHONY: _issue-graph
# _issue-graph: Draw the open-issue graph for /docs/issue-graph/ into target/issue-graph with Osprey's
#               unpublished @osprey/issue-graph at a pinned, hash-checked commit (needs gh signed in or
#               GH_TOKEN). Expected result: "Wrote .../graph.svg: N open issues, M relationships." [PACKAGE-ISSUE-GRAPH]
_issue-graph: $(TOOLCHAIN) target/osprey-pkg
	rm -rf target/issue-graph
	scripts/packages/issue-graph.sh $(abspath target/issue-graph)

.PHONY: _registry-website-release
# _registry-website-release: The production website in target/registry-site, built against the
#                            REGISTRY_API_ORIGIN and REGISTRY_CONTENT_ORIGIN it must name.
_registry-website-release:

.PHONY: _registry-website-serve _registry-website-preview
# _registry-website-serve: Serve the built preview and live folder catalog together on localhost:4187.
_registry-website-serve:
	python3 scripts/packages/serve-registry-preview.py

# _registry-website-preview: Render searchable local packages from registry-serve into target/registry-site-preview.
_registry-website-preview: _registry-website target/osprey-pkg
	bash scripts/packages/registry-preview.sh
