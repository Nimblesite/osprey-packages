// The package registry's contracts: its security suites gate CI and local
// tests with a real uv, each app has one memory strategy (client GC, APIs ARC,
// WASM ARC) that every build, suite and hunt uses, and nested compiler invocations keep
// the selected compiler and strategy over stale inherited E2E context.
// Run from the repository root:
//   node --test scripts/ci/ci-registry-contract-tests.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'

const workflow = '.github/workflows/ci.yml'
const recipes = 'Makefile'

// One job's block of the workflow, and one make target's commands, read as text.
const job = (name) => readFileSync(workflow, 'utf8').replaceAll('\r\n', '\n').split(/(?=^  [\w-]+:\s*$)/m)
  .find((block) => block.startsWith(`  ${name}:`)) ?? ''
// A checked-in workflow's text and the one step script `pattern` captures in it.
function stepScript(path, pattern) {
  const text = readFileSync(path, 'utf8')
  const script = text.match(pattern)?.[1]
  assert.ok(script, `${path} holds the step ${pattern}`)
  return [text, script]
}
function makeRecipe(name) {
  const commands = []
  let active = false
  for (const line of [...readFileSync(recipes, 'utf8').split('\n'), '.end-of-file:']) {
    if (line.startsWith(`${name}:`)) { active = true; continue }
    if (active && /^[^\s#][^:]*:/.test(line)) break
    if (active && line.startsWith('\t')) commands.push(line.trim())
  }
  return commands
}

function assertRealUv(registry) {
  for (const requirement of [/uses: astral-sh\/setup-uv@[0-9a-f]{40}\b/,
    /version: "0\.11\.3"/, /python-version: "3\.12"/, /uv python install 3\.12/, /run: chmod \+x target\/osprey\/osprey target\/osprey-pkg/]) assert.match(registry, requirement)
  const available = registry.indexOf('uv --version')
  assert.ok(available >= 0, 'real uv must be available')
  assert.ok(available < registry.indexOf('make -o target/osprey-pkg _test_${{ matrix.group }}'), 'uv must be installed before package tests')
  assert.ok(makeRecipe('ci').includes('$(MAKE) _test_registry REGISTRY_COVERAGE=target/coverage'))
}

const cliSuites = ['core/fixture-check', 'cli/tests', 'cli/e2e', 'core/tests']
const apiSuites = ['api/tests']
const wasmSuites = ['web', 'web/editor/tests']
const registrySuites = [...cliSuites, ...apiSuites, ...wasmSuites]
const variableOf = (suite) => (cliSuites.includes(suite) ? 'CLI_MEMORY' : apiSuites.includes(suite) ? 'API_MEMORY' : 'WASM_MEMORY')
const strategyOf = (suite) => (cliSuites.includes(suite) ? 'gc' : 'arc')

// A fake compiler records, for every process the Make target starts, its argv plus
// the two E2E selection variables. Only those three fields are stored — no secret
// from the inherited environment — and the contract is read from real child
// processes rather than a source-text mirror.

function registryFixture() {
  mkdirSync(resolve('target'), { recursive: true })
  const root = mkdtempSync(resolve('target/registry-selection-'))
  const compiler = join(root, 'osprey')
  writeFileSync(compiler, `#!${process.execPath}

const fs = require('node:fs');
fs.appendFileSync(process.env.REGISTRY_TEST_RECEIPT, JSON.stringify({ argv: process.argv.slice(2),
  OSPREY_E2E_COMPILER: process.env.OSPREY_E2E_COMPILER, OSPREY_E2E_MEMORY: process.env.OSPREY_E2E_MEMORY }) + '\\n');
const line = fs.readFileSync('scripts/packages/suite-tests.tsv', 'utf8').split('\\n').find((text) => text.startsWith(process.argv[3] + '\\t'));
const count = line.split('\\t')[1];
console.log(\`1..\${count}\\n# tests=\${count} passed=\${count} failed=0 skipped=0\`);
`, { mode: 0o755 })
  nativePythonFixture(root)
  return { root, compiler, receipt: join(root, 'receipt.jsonl') }
}

function nativePythonFixture(root) {
  writeFileSync(join(root, 'python3'), `#!${process.execPath}

const fs = require('node:fs');

const scripts = ['scripts/packages/test-package-publication.py', 'scripts/packages/test-package-interruption.py', 'scripts/packages/test-package-sha256.py'];
if (process.argv.length !== 3 || !scripts.includes(process.argv[2])) process.exitCode = 1;
else fs.appendFileSync(process.env.REGISTRY_TEST_RECEIPT + '.native', JSON.stringify({
  script: process.argv[2], compiler: process.env.OSPREY_E2E_COMPILER,
  memory: process.env.OSPREY_E2E_MEMORY, client: process.env.OSPREY_PACKAGE_CLIENT }) + '\\n');
`, { mode: 0o755 })
}

function registryEnv({ root, receipt }, overrides) {
  const env = { ...process.env, PATH: `${root}:${process.env.PATH ?? ''}`, REGISTRY_TEST_RECEIPT: receipt }
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[name]
    else env[name] = value
  }
  return env
}

function runRegistryMake(fixture, overrides) {
  // This fixture exercises suite invocation with a stub compiler. The real build stages verified registry inputs.
  const result = spawnSync('make', ['-s', '-f', recipes, '-o', '_registry-core-inputs', '-o', '_registry-editor-inputs', '_test_registry',
    `BIN=${relative(process.cwd(), fixture.compiler)}`], { encoding: 'utf8', env: registryEnv(fixture, overrides) })
  return { result, invocations: registryCalls(fixture.receipt), native: registryCalls(fixture.receipt + '.native') }
}

// The three suite groups phase 2 runs in parallel; _test_registry runs them in this order.
const suiteGroups = ['_test_cli', '_test_core', '_test_api', '_test_web']
const suiteCommands = () => suiteGroups.flatMap(makeRecipe)

function registryCalls(path) {
  const recorded = existsSync(path) ? readFileSync(path, 'utf8') : ''
  return recorded.split('\n').filter(Boolean).map(line => JSON.parse(line))
}

function assertNativeRegistryCalls(native, fixture) {
  assert.deepEqual(native.map(call => call.script), ['scripts/packages/test-package-publication.py', 'scripts/packages/test-package-interruption.py', 'scripts/packages/test-package-sha256.py'])
  for (const call of native.slice(0, 2)) {
    assert.equal(call.compiler, fixture.compiler)
    assert.equal(call.memory, 'gc')
    assert.equal(call.client, process.env.OSPREY_PACKAGE_CLIENT || resolve('target/osprey-pkg'))
  }
}

function withRegistryFixture(body) {
  const fixture = registryFixture()
  try { body(fixture) } finally { rmSync(fixture.root, { recursive: true, force: true }) }
}

{
  test('hosted registry browser and database tests gate CI on prebuilt inputs', () => {
    const build = job('build'), site = job('build-site'), editor = job('build-editor'), tests = job('build-hosted-tests'), policy = job('test-policy'), hosted = job('test-hosted')
    for (const [text, pattern] of [
      [build, /make -j3 target\/osprey-pkg target\/osprey-registry _registry-migration-tool/],
      [build, /target\/osprey-registry\n/],
      [site, /make _registry-website-fixture/], [site, /target\/registry-site-build\/hosted-fixture\//],
      [editor, /needs: \[build\]/], [editor, /make -o target\/osprey-pkg target\/package-workspace\.wasm/],
      [policy, /needs: \[build\]/], [policy, /make _registry-policy-verify/],
      [hosted, /needs: \[build, build-site, build-hosted-tests\]\n/], [hosted, /shard: \[publication, workflow-and-db, browser\]/],
      [tests, /make _registry-live-tests-build REGISTRY_COVERAGE=target\/coverage/], [tests, /name: hosted-tests\s+path: target\/hosted-tests\//],
      [hosted, /name: hosted-tests\s+path: target\/hosted-tests\n/], [build, /key: registry-tools-\$\{\{ runner\.os \}\}\$\{\{ steps\.migrator\.outputs\.pin \}\}/],
      [hosted, /name: website-fixture\s+path: target\/registry-site-build\/hosted-fixture/],
      [hosted, /name: coverage-hosted-\$\{\{ matrix\.shard \}\}/]
    ]) assert.match(text, pattern)
    for (const [text, pattern] of [
      [build, /setup-wasm|_registry-website-fixture|package-workspace\.wasm/],
      [site, /needs:|package-workspace\.wasm/], [tests, /needs:|actions\/cache|restore-keys/],
      [policy, /website-fixture|playwright|setup-wasm|setup-dotnet/],
      [hosted, /make _registry-(?:website-fixture|migration-tool|policy-verify)|setup-dotnet/]
    ]) assert.doesNotMatch(text, pattern)
    const restoreBinaries = hosted.indexOf('chmod u+x target/osprey-pkg target/registry-tools/*/bin/DataProviderMigrate')
    assert.ok(restoreBinaries >= 0 && restoreBinaries < hosted.indexOf('make _registry-integration-verify'))
    assert.match(makeRecipe('_registry-integration-verify').join('\n'), /REGISTRY_BROWSER_CHECK=1 \$\(MAKE\) _registry-live-db-verify/)
    for (const budgeted of [job('test'), job('test-web'), job('test-policy'), hosted, job('proofs')]) {
      assert.match(budgeted, /scripts\/packages\/run-with-budget\.sh/, 'every CI test/proof job enforces a time budget')
    }
    assert.match(job('ci'), /needs: \[analysis, build, build-site, build-hosted-tests, build-editor, test, test-web, test-policy, proofs, test-hosted, coverage\]/)
    for (const required of ['build-site', 'build-hosted-tests', 'build-editor', 'test-web', 'test-policy']) {
      assert.ok(job('ci').includes(`needs.${required}.result`), `${required} blocks promotion on failure`)
    }
    assert.match(job('ci'), /if: always\(\)/)
  })

  test('phase 1 gates analysis: warnings are errors, sources are formatted, duplication stays under 1.9%', () => {
    const analysis = job('analysis')
    assert.ok(analysis.includes('run: make _lint'), 'phase 1 analysis gates lint')
    assert.doesNotMatch(analysis, /needs:/, 'analysis runs beside the build in phase 1')
    assert.doesNotMatch(job('build'), /needs:/, 'the build runs beside analysis in phase 1')
    const lint = makeRecipe('_lint').join('\n')
    for (const gate of ['$(LINT_PROJECT)', 'fmt --check src/manager', 'scripts/deslop.sh']) assert.ok(lint.includes(gate), gate)
    const project = readFileSync(recipes, 'utf8').match(/^LINT_PROJECT = (.*)$/m)?.[1] ?? ''
    for (const mode of ['--check --warnings-as-errors', '[ -z "$$out" ]']) assert.ok(project.includes(mode), `every project fails on any diagnostic: ${mode}`)
    assert.doesNotMatch(lint + project, /-d "?\$\$1\/src/, 'no project is skipped')
    assert.ok(lint.includes("printf '%s\\n' $(LINT_PROJECTS) | xargs "), 'every project reaches the linter unfiltered')
    // Only fetched packages, and the two projects whose imports need a running registry (the e2e suite builds them), are left out.
    const projects = readFileSync(recipes, 'utf8').match(/^LINT_PROJECTS = (.*)$/m)?.[1] ?? ''
    assert.ok(projects.includes('find src/manager -name osprey.toml'))
    assert.deepEqual([...projects.matchAll(/-not -path '([^']+)'/g)].map((found) => found[1]), ['*/.osprey/*', '*/@demo/report/*', '*/e2e/consumer/*'])
    const manifests = readdirSync('src', { recursive: true }).filter((path) => /(^|[\\/])osprey\.toml$/.test(path) && !/\.osprey[\\/]|sample-registry|consumer/.test(path))
    assert.ok(manifests.length >= 17, `${manifests.length} projects`)
    for (const manifest of manifests) {
      const levels = readFileSync(join('src', manifest), 'utf8')
      for (const unused of ['import', 'private', 'variable', 'parameter', 'pattern-binding', 'handler-parameter', 'result'])
        assert.match(levels, new RegExp(`^unused-${unused} = "deny"$`, 'm'), `${manifest}: unused-${unused} is an error`)
    }
    const editor = job('build-editor')
    assert.ok(editor.includes('make -o target/osprey-pkg target/package-workspace.wasm'), 'CI builds the workspace editor')
    assert.doesNotMatch(editor + analysis, /::warning::|continue-on-error|\bif (!|test|\[)|\|\| true/, 'a project that cannot be analysed or built fails CI')
    assert.match(readFileSync('.deslop.toml', 'utf8'), /max_duplication_percent = 1\.9$/m)
    const deslop = readFileSync('scripts/deslop.sh', 'utf8')
    const deslopVer = deslop.match(/^tag=v(\d+)\.(\d+)\.(\d+)$/m)
    assert.ok(deslopVer && (Number(deslopVer[1]) > 0 || Number(deslopVer[2]) >= 54), 'scripts/deslop.sh must pin deslop >= v0.54.0 so CI matches the real code-LOC denominator')
    assert.doesNotMatch(readFileSync('Makefile', 'utf8'), /--no-warnings/, 'no build silences warnings')
  })

  test('no build pulls from Docker Hub, which refuses shared runners, and every image is pinned by digest', () => {
    const pinned = /^(mirror\.gcr\.io|mcr\.microsoft\.com)\/[^\s@]+@sha256:[0-9a-f]{64}$/
    const workflow = readFileSync('.github/workflows/pages.yml', 'utf8')
    const builders = [...workflow.matchAll(/docker\/setup-buildx-action@.*\n(?:\s+with:\n\s+driver-opts: image=(\S+))?/g)].map((found) => found[1] ?? 'Docker Hub default')
    const dockerfiles = ['Dockerfile', 'Dockerfile.migrator'].map((name) => readFileSync(`src/manager/ops/${name}`, 'utf8'))
    const stages = dockerfiles.flatMap((text) => [...text.matchAll(/^FROM \S+ AS (\S+)/gm)].map((found) => found[1]))
    const bases = dockerfiles.flatMap((text) => [...text.matchAll(/^FROM (\S+)/gm)].map((found) => found[1])).filter((image) => !stages.includes(image))
    assert.deepEqual([builders.length, bases.length], [2, 3])
    for (const image of [...builders, ...bases]) assert.match(image, pinned)
  })

  test('release proofs gate phase 1; osprey hunt stays a local target until the toolchain ships its KLEE runtime', () => {
    const proofs = job('proofs')
    assert.doesNotMatch(proofs, /needs:/)
    assert.ok(proofs.includes('make _release-proofs'))
    assert.ok(proofs.includes('make _proof-guard'))
    assert.ok(makeRecipe('_release-proofs').some((line) => line.includes('scripts/proof-guard.sh --audit _release-proofs ReleaseIR')))
    for (const guard of ['proof-guard.sh', 'hollow-assertions.sh', 'proof-guard.test.sh', 'hollow-assertions.test.sh'])
      assert.ok(makeRecipe('_lint').some((line) => line.trim() === `scripts/${guard}`), guard)
    assert.match(job('ci'), /needs\.proofs\.result/)
    const proofRunner = readFileSync('scripts/packages/prove-release-bytes.sh', 'utf8')
    const proofSource = readFileSync('scripts/packages/proofs/ReleaseBytes.lean', 'utf8')
    assert.match(proofRunner, /^mutations=\(commitHexMutation uriByteMutation\)$/m)
    const proved = [...proofSource.matchAll(/^theorem (\w+)/gm)].map(([, name]) => name).filter((name) => !name.endsWith('Mutation'))
    assert.equal(proved.length, 17, 'a deleted release theorem fails here; a new one raises both counts')
    assert.match(proofRunner, /^required=17$/m)
    assert.match(proofRunner, /^\[\[ \$\(wc -w <<< "\$theorems"\) -eq \$required \]\] \|\| \{ echo [^\n]+ >&2; exit 1; \}$/m)
    assert.match(proofRunner, /for theorem in "\$\{mutations\[@\]\}"; do echo "mutant \$theorem"; done/)
    assert.match(proofRunner, /for theorem in "\$\{mutations\[@\]\}"; do\s+checkProof mutant "\$theorem"/)
    assert.match(proofSource, /theorem commitHexMutation :[^]*?bit true[^]*?commitHexPolicy 103 = false := by decide \+kernel/)
    assert.match(proofSource, /theorem uriByteMutation :[^]*?bit true[^]*?uriBytePolicy 92 = false := by decide \+kernel/)
    assert.doesNotMatch(readFileSync(workflow, 'utf8'), /make _hunt|klee/i, 'CI runs no hunt')
    assert.match(readFileSync(recipes, 'utf8'), /^HUNT_PROGRAMS = cli:\$\(CLI_MEMORY\) api:\$\(API_MEMORY\) api\/hosted:\$\(API_MEMORY\) api\/scan:\$\(API_MEMORY\) api\/collect:\$\(API_MEMORY\)$/m)
    assert.ok(makeRecipe('_hunt').some((line) => line.includes('$(OSPREY) hunt src/manager/$$p --memory=$$memory')))
  })

  test('each app has one memory strategy: client GC, folder and hosted APIs ARC, WASM ARC', () => {
    const make = readFileSync(recipes, 'utf8')
    for (const [name, value] of [['CLI', 'gc'], ['API', 'arc'], ['WASM', 'arc']]) {
      assert.equal(make.match(new RegExp(`^${name}_MEMORY = `, 'gm'))?.length, 1, `${name}_MEMORY is defined once`)
      assert.match(make, new RegExp(`^${name}_MEMORY = ${value}$`, 'm'))
    }
    assert.ok(make.includes('build src/manager/cli --memory=$(CLI_MEMORY) '))
    for (const app of ['api', 'api/hosted']) assert.ok(make.includes(`build src/manager/${app} --memory=$(API_MEMORY) `), app)
    assert.ok(make.includes('build src/manager/web/editor --target=wasm32 --memory=$(WASM_MEMORY) '))
    assert.ok(make.includes('build $(REGISTRY_WEB)/site --target=wasm32 --memory=$(WASM_MEMORY) '))
    assert.doesNotMatch(make, /--memory=(gc|arc)\b|REGISTRY_MEMORY|HUNT_MEMORY|NATIVE_MEMORY/, 'no target picks a strategy of its own')
    assert.doesNotMatch(readFileSync(workflow, 'utf8'), /matrix\.memory|memory: \[/, 'CI runs each suite once')
  })

  test('every suite\'s coverage reaches the gate, and the gate reads reports only', () => {
    const registry = job('test')
    assert.ok(registry.includes('REGISTRY_COVERAGE=target/coverage'))
    assert.match(registry, /name: coverage-\$\{\{ matrix\.group \}\}/)
    assert.match(registry, /group: \[cli, core, api\]/)
    assert.match(job('test-web'), /needs: \[build, build-editor\]/)
    assert.match(job('test-web'), /make -o target\/osprey-pkg _test_web REGISTRY_COVERAGE=target\/coverage/)
    assert.match(job('test-web'), /name: coverage-web/)
    assert.deepEqual(makeRecipe('_test_registry'), [], '_test_registry only orders the groups')
    const makefile = readFileSync(recipes, 'utf8')
    assert.match(makefile, /^_test_registry: _test_cli _test_core _test_api _test_web$/m)
    assert.match(makefile, /^_test_cli:$/m, 'CLI tests can start without approved dependency pins')
    assert.match(makefile, /^_test_core: _registry-core-inputs$/m, 'Core still requires approved packages')
    const coverage = job('coverage')
    assert.match(coverage, /needs: \[test, test-web, test-hosted\]/)
    assert.match(coverage, /node scripts\/coverage\.mjs \. target\/coverage\/\*\.json/)
    assert.doesNotMatch(coverage, /osprey test|make /, 'phase 3 runs no test')
    for (const group of suiteGroups) {
      const commands = makeRecipe(group)
      const first = commands.findIndex((line) => line.includes('$(call registry_coverage,'))
      const made = commands.indexOf('$(if $(REGISTRY_COVERAGE),mkdir -p $(REGISTRY_COVERAGE))')
      assert.ok(made === 0 && made < first, `${group}: a fresh runner has no coverage directory: it is made before the first suite writes to it`)
    }
    const commands = suiteCommands()
    for (const suite of registrySuites) assert.ok(commands.some((line) => line.endsWith(`$(call registry_coverage,${suite.replaceAll('/', '-')})`)), suite)
  })

  test('make ci gates coverage like CI: fresh reports, then the gate, last', () => {
    const dry = spawnSync('make', ['-n', '-f', recipes, 'ci', 'BIN=/bin/true'], { encoding: 'utf8' })
    assert.equal(dry.status, 0, dry.stdout + dry.stderr)
    const lines = dry.stdout.split('\n')
    const at = (pattern) => lines.findIndex((line) => pattern.test(line))
    const cleared = at(/rm -rf target\/coverage\b/)
    const suites = at(/_test_registry REGISTRY_COVERAGE=target\/coverage/)
    const hosted = at(/_registry-integration-check REGISTRY_COVERAGE=target\/coverage/)
    const gate = at(/node scripts\/coverage\.mjs \. target\/coverage\/\*\.json/)
    for (const [name, index] of Object.entries({ cleared, suites, hosted, gate })) assert.ok(index >= 0, `make ci must run: ${name}`)
    assert.ok(cleared < suites && suites < gate && hosted < gate, 'stale reports are cleared, the native and hosted suites report, then the gate reads them')
    assert.equal(gate, Math.max(...lines.map((line, i) => (/node |\$\(MAKE\)|make /.test(line) ? i : -1))), 'the coverage gate is the last step of make ci')
  })

  test('package manager security suites gate CI and local tests, each under its app\'s strategy', () => {
    const registry = job('test')
    assert.match(registry, /needs: \[build\]\n/, "tests start on the build; the final CI gate still requires analysis")
    assert.ok(registry.includes('name: "Tests: ${{ matrix.group }}"'))
    assert.ok(registry.includes('make -o target/osprey-pkg _test_${{ matrix.group }} REGISTRY_COVERAGE=target/coverage'))
    assertRealUv(registry)
    const commands = suiteCommands()
    assert.ok(makeRecipe('_test_cli').includes('$(MAKE) _package-hashing'), 'allocation-free hashing runs with the client group')
    for (const script of ['publication', 'interruption']) assert.match(commands.join('\n'), new RegExp(`OSPREY_PACKAGE_CLIENT=.*target/osprey-pkg.*python3 scripts/packages/test-package-${script}\\.py`))
    for (const suite of registrySuites) {
      const expected = `$(SUITE) test src/manager/${suite} --memory=$(${variableOf(suite)}) $(call registry_coverage,${suite.replaceAll('/', '-')})`
      assert.ok(commands.some(command => command === expected || command === `OSPREY_E2E_PORT=$(E2E_PORT) ${expected}`), suite)
    }
  })

  test('registry suites keep the selected compiler and each app\'s strategy over stale inherited E2E context', () => {
    withRegistryFixture(fixture => {
      const { result, invocations, native } = runRegistryMake(fixture, {
        OSPREY_E2E_COMPILER: '/stale/compiler', OSPREY_E2E_MEMORY: 'default' })
      assert.equal(result.status, 0, result.stdout + result.stderr)
      assertNativeRegistryCalls(native, fixture)
      // Order proves the fail-fast fixture suite still runs first; no second client is built.
      assert.deepEqual(invocations.map(seen => seen.argv.slice(0, 2)), registrySuites.map(suite => ['test', `src/manager/${suite}`]))
      for (const seen of invocations) {
        const suite = seen.argv[1].slice('src/manager/'.length)
        assert.equal(seen.OSPREY_E2E_COMPILER, fixture.compiler)
        assert.ok(isAbsolute(seen.OSPREY_E2E_COMPILER), 'selection must stay absolute')
        assert.equal(seen.OSPREY_E2E_MEMORY, 'gc')
        assert.ok(seen.argv.includes(`--memory=${strategyOf(suite)}`), `${suite} must run ${strategyOf(suite)}`)
        assert.equal(seen.argv.filter(arg => arg.startsWith('--memory=')).length, 1, `${suite} has one strategy`)
      }
    })
  })
}

test('deploy verifies the live catalog after Cloud Run rolls [PACKAGE-HOSTED-RELEASE]', () => {
  const [deploy, probe] = stepScript('.github/workflows/pages.yml', /id: catalog-smoke\n        run: \|\n((?: {10}[^\n]+\n)+)/)
  assert.ok(deploy.indexOf('id: catalog-smoke') > deploy.indexOf('run: scripts/packages/roll-registry-image.sh'))
  const temp = mkdtempSync(join(tmpdir(), 'rollout-'))
  const curl = `curl() {
    [[ "$*" == *"--fail"* && "$*" == *"https://packages-api.ospreylang.dev/v1/packages"* &&
       "$*" == *"Cookie: registry-deploy-probe=1"* ]] || return 90
    printf 'HTTP/2 200\\r\\n\\r\\n' > "$RUNNER_TEMP/catalog-headers"
    printf '%s' "$FIXTURE_REPLY"
    return "$FIXTURE_EXIT"
  }`
  const check = (body, status = 0) => spawnSync('bash', ['-euo', 'pipefail', '-c', curl + '\n' + probe], {
    env: { ...process.env, RUNNER_TEMP: temp, FIXTURE_REPLY: body, FIXTURE_EXIT: String(status) }
  }).status
  assert.equal(check('{"packages":[]}'), 0)
  for (const body of ['{"code":"registry.not-ready"}', '[]', '{"packages":null}', '<html>', '{"packages":[]} {}']) {
    assert.notEqual(check(body), 0, body)
  }
  assert.notEqual(check('{"packages":[]}', 22), 0, 'HTTP failure must fail the step even with a valid body')
})

test('the catalog limits agree everywhere and a nearly full catalog warns [PACKAGE-HOSTED-ROUTES-CATALOG]', () => {
  const schema = readFileSync('src/manager/ops/supabase/migrations/schema.yaml', 'utf8')
  const reader = readFileSync('src/manager/core/src/public_catalog.osp', 'utf8')
  const script = 'scripts/packages/check-catalog-room.sh'
  const readable = Number(reader.match(/maxBytes = (\d+)/)?.[1])
  const stored = Number(schema.match(/octet_length\(body\) BETWEEN 1 AND (\d+)/)?.[1])
  const publishing = Number(readFileSync(script, 'utf8').match(/^limit=(\d+)$/m)?.[1])
  assert.equal(stored, readable, 'the database stores exactly what the API and client read')
  assert.match(schema, new RegExp(`<= ${publishing}\\b`), 'the warning measures the limit publishing enforces')
  assert.ok(publishing * 2 <= readable, 'publishing stops well before reading would')
  const room = body => spawnSync('bash', [script], { input: body, encoding: 'utf8' })
  const catalog = padding => JSON.stringify({ packages: [{ summary: 'é', keywords: [], releases: [{ notices: [] }, { notices: ['x'.repeat(padding)] }] }] })
  // Each release counts its summary (2 bytes), keywords (2) and 1024; one notice list is 2 bytes, the other its text and 4.
  const fixed = 2 * (2 + 2 + 1024) + 2 + 4
  const warnsAt = Math.ceil(publishing * 0.8) - fixed
  assert.equal(room('{"packages":[]}').stdout, `The catalog uses 0% of its publishing limit (0 of ${publishing} bytes).\n`)
  for (const [padding, warns] of [[0, false], [warnsAt - 1, false], [warnsAt, true], [publishing, true]]) {
    const seen = room(catalog(padding))
    assert.equal(seen.status, 0, seen.stderr)
    assert.ok(seen.stdout.includes(`(${fixed + padding} of ${publishing} bytes)`), seen.stdout)
    assert.equal(seen.stdout.includes('::warning '), warns, seen.stdout)
  }
  const headed = lines => {
    const headers = join(mkdtempSync(join(tmpdir(), 'catalog-')), 'headers')
    writeFileSync(headers, ['HTTP/2 200', ...lines, '', ''].join('\r\n'))
    return spawnSync('bash', [script, headers], { input: '{"packages":[]}', encoding: 'utf8' })
  }
  for (const [lines, count] of [[[], ''], [['x-registry-catalog-left-out: 0'], ''], [['X-Registry-Catalog-Left-Out: 2'], '2'], [['etag: "a"', 'x-registry-catalog-left-out: 13'], '13']]) {
    const seen = headed(lines)
    assert.equal(seen.status, 0, seen.stderr)
    assert.equal(seen.stdout.match(/The API left out (\d+) entries/)?.[1] ?? '', count, seen.stdout)
  }
  for (const body of ['', '[]', '{"packages":null}', '{"packages":[]} {}', '<html>']) assert.notEqual(room(body).status, 0, body)
})

test('host archives exclude registry package files before unpacking or packaging [PACKAGE-RELEASED-OSPREY]', () => {
  const installer = readFileSync('scripts/osprey-toolchain.sh', 'utf8')
  const verified = installer.indexOf('sha256_check "$sha" "$scratch/$name.tar.gz"')
  const listed = installer.indexOf('tar -tzf "$scratch/$name.tar.gz" | verify_host_paths')
  assert.ok(verified >= 0 && verified < listed && listed < installer.indexOf('tar -xzf'), 'verify the digest and inspect member names before unpacking')
  assert.match(installer, /find \. -print \| verify_host_paths/)

  const build = readFileSync('.github/actions/build-client/action.yml', 'utf8')
  const archive = build.match(/    - name: Archive\n[\s\S]*?(?=\n    # )/)?.[0] ?? ''
  const checked = archive.indexOf('find "dist/$name" -print | bash scripts/osprey-toolchain.sh --verify-host-paths')
  assert.ok(checked > archive.indexOf('cp LICENSE') && checked < archive.indexOf('7z a') && checked < archive.indexOf('tar -czf'),
    'verify the complete client staging directory before creating ZIP or tar assets')
})

test('release workflow ships package-workspace.wasm alongside all 3 host archives (#112)', () => {
  const release = readFileSync('.github/workflows/release.yml', 'utf8')
  const workspace = release.match(/^  workspace:\n([\s\S]*?)(?=\n  [a-z][a-z0-9-]*:\n)/m)?.[0] ?? ''
  const publish = release.match(/^  publish:\n([\s\S]*?)(?=\n  [a-z][a-z0-9-]*:\n)/m)?.[0] ?? ''
  assert.ok(workspace.length > 0, 'workspace job present')
  assert.doesNotMatch(workspace, /^\s*if:\s*false\b/m, 'workspace job is enabled')
  assert.match(workspace, /make target\/package-workspace\.wasm/)
  assert.match(workspace, /actions\/attest-build-provenance@/)
  assert.match(publish, /needs:\s*\[client,\s*workspace\]/, 'publish waits for both client and workspace')
  assert.match(publish, /test "\$\(wc -l < SHA256SUMS\)" -eq 4/, 'SHA256SUMS covers all 4 release assets')
})

test('a pull request that changes the client toolchain builds every platform the way the release does [PACKAGE-CLIENT-RELEASE]', () => {
  const job = (file, name) => readFileSync(`.github/workflows/${file}`, 'utf8').match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=\\n  [a-z][a-z0-9-]*:\\n|$(?![\\s\\S]))`, 'm'))?.[0] ?? ''
  const check = job('clients.yml', 'client')
  const release = job('release.yml', 'client')
  const platforms = text => text.match(/^ +- \{ platform: .*\}$/gm) ?? []
  assert.equal(platforms(release).length, 3, 'the release builds three platforms')
  assert.deepEqual(platforms(check), platforms(release), 'both build the same platforms on the same runners')
  for (const text of [check, release]) assert.match(text, /uses: \.\/\.github\/actions\/build-client\n/)

  const workflow = readFileSync('.github/workflows/clients.yml', 'utf8')
  assert.doesNotMatch(workflow, /: write\b|secrets\.|pull_request_target/, 'the check holds no release permission or secret')
  for (const path of ['scripts/osprey-toolchain.sh', 'src/manager/cli/lib/**', 'src/manager/cli/src/**', 'src/manager/core/**', '!src/manager/core/tests/**', 'scripts/release/**', '.github/actions/build-client/**', '.github/workflows/clients.yml', '.github/workflows/release.yml']) {
    assert.ok(workflow.includes(`      - '${path}'\n`), `${path} triggers the client check`)
  }
  const action = readFileSync('.github/actions/build-client/action.yml', 'utf8')
  for (const step of ['make _toolchain', 'make target/osprey-pkg', 'check-link-refusal.sh', 'check-fetch.sh', '--version']) {
    assert.ok(action.includes(step), `the shared build runs ${step}`)
  }
  assert.doesNotMatch(action, /continue-on-error|^ +if: false/m)
})

test('the release action installs only the signed archive from the requested tag [PACKAGE-HOSTED-PUBLISH-CI]', () => {
  const action = readFileSync('.github/actions/release/action.yml', 'utf8')
  const install = action.match(/    - name: Download and verify osprey-pkg\n[\s\S]*?      run: \|\n([\s\S]*?)\n    - name: Request and sign release intent/)?.[1]
  assert.ok(install)
  const root = mkdtempSync(join(tmpdir(), 'osprey-release-install-'))
  const tag = 'v0.3.0'
  const packageDir = `osprey-pkg-${tag}-linux-x64`
  const asset = `${packageDir}.tar.gz`
  const releaseUrl = `https://github.com/Nimblesite/osprey-packages/releases/download/${tag}`
  const names = [asset, 'SHA256SUMS', 'SHA256SUMS.sigstore.json']
  try {
    mkdirSync(join(root, packageDir))
    writeFileSync(join(root, packageDir, 'osprey-pkg'), '#!/bin/bash\nprintf "verified binary\u005cn"\n')
    assert.equal(spawnSync('tar', ['-czf', asset, packageDir], { cwd: root }).status, 0)
    const digest = createHash('sha256').update(readFileSync(join(root, asset))).digest('hex')
    const checksum = `${digest}  ${asset}\n`
    writeFileSync(join(root, 'SHA256SUMS.sigstore.json'), '{}')
    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'uname'), '#!/bin/bash\ncase "$1" in -s) echo Linux;; -m) echo x86_64;; esac\n', { mode: 0o700 })
    writeFileSync(join(bin, 'curl'), `#!/bin/bash
printf '%s\\n' "$*" >> "$FIXTURE_DOWNLOADS"
for arg in "$@"; do
  case "$arg" in https://*) file="\${arg##*/}";; esac
done
[[ "$file" != "$FIXTURE_UNAVAILABLE" ]] && cp "$FIXTURE_ROOT/$file" "\${!#}"
`, { mode: 0o700 })
    writeFileSync(join(bin, 'cosign'), '#!/bin/bash\nprintf "%s\\n" "$@" > "$FIXTURE_VERIFICATION"\nexit "$FIXTURE_SIGNER"\n', { mode: 0o700 })

    function run(name, { sums = checksum, signer = 0, unavailable = '', version = tag } = {}) {
      const work = join(root, name)
      mkdirSync(work)
      for (const file of ['environment', 'downloads', 'verification']) writeFileSync(join(work, file), '')
      writeFileSync(join(root, 'SHA256SUMS'), sums)
      const result = spawnSync('bash', ['-c', install], { encoding: 'utf8', env: {
        ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: work, PKG_VERSION: version,
        GITHUB_ENV: join(work, 'environment'), FIXTURE_ROOT: root, FIXTURE_SIGNER: String(signer),
        FIXTURE_UNAVAILABLE: unavailable, FIXTURE_DOWNLOADS: join(work, 'downloads'), FIXTURE_VERIFICATION: join(work, 'verification')
      } })
      assert.ifError(result.error)
      const read = file => readFileSync(join(work, file), 'utf8').trim()
      return { result, environment: read('environment'), downloads: read('downloads'), verification: read('verification'),
        staged: readdirSync(work).filter(file => file.startsWith('osprey-release.')) }
    }

    const valid = run('valid')
    assert.equal(valid.result.status, 0, valid.result.stderr)
    assert.equal(valid.staged.length, 1)
    const binary = valid.environment.match(/^OSPREY_PKG_BIN=(.+)$/m)?.[1]
    assert.equal(spawnSync(binary, { encoding: 'utf8' }).stdout.trim(), 'verified binary')
    assert.match(valid.verification, /--certificate-oidc-issuer\nhttps:\/\/token\.actions\.githubusercontent\.com/)
    assert.ok(valid.verification.includes(`https://github.com/Nimblesite/osprey-packages/.github/workflows/release.yml@refs/tags/${tag}\n`))
    const downloads = valid.downloads.split('\n')
    assert.equal(downloads.length, names.length)
    for (const [index, name] of names.entries()) {
      assert.ok(downloads[index].includes(`${releaseUrl}/${name}`), downloads[index])
      assert.match(downloads[index], /^-q .*--proto =https --proto-redir =https /)
      assert.match(downloads[index], /--retry 3 .*--retry-max-time 45 .*--max-time 30 /)
    }
    for (const [name, options] of [
      ['missing-asset', { unavailable: asset }], ['refused-signature', { signer: 1 }],
      ['different-hash', { sums: `${'0'.repeat(64)}  ${asset}\n` }],
      ['ambiguous-hash', { sums: checksum + checksum }], ['invalid-tag', { version: 'main' }]
    ]) {
      const failed = run(name, options)
      assert.notEqual(failed.result.status, 0, name)
      assert.equal(failed.environment, '', name)
      assert.deepEqual(failed.staged, [], name)
      if (name === 'invalid-tag') assert.equal(failed.downloads, '', name)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the release action defaults to a client that can release a 24 MB package (#146) and JSON assets with fractions (#176) [PACKAGE-HOSTED-PUBLISH-CI]', () => {
  const action = readFileSync('.github/actions/release/action.yml', 'utf8')
  const tag = action.match(/  osprey-pkg-version:\n[\s\S]*?    default: (\S+)\n/)?.[1]
  assert.match(tag ?? '', /^v\d+\.\d+\.\d+$/, 'a plain release tag')
  const [major, minor, patch] = tag.slice(1).split('.').map(Number)
  // v0.9.0 reads large packages linearly but its own asset gate refuses RFC 8259 fractions and exponents (#176).
  assert.ok(major > 0 || minor > 9 || (minor === 9 && patch >= 1), `${tag} predates v0.9.1: linear host reads and RFC 8259 JSON assets`)
  assert.ok(action.includes(`osprey-pkg-version must be a release tag such as ${tag}`), 'the refusal names the default tag')
})

test('the release action emits links only for a successful, unambiguous intent [PACKAGE-HOSTED-PUBLISH-CI]', () => {
  const [, publish] = stepScript('.github/actions/release/action.yml', /    - name: Request and sign release intent\n[\s\S]*?      run: \|\n([\s\S]*)/)
  const root = mkdtempSync(join(tmpdir(), 'osprey-release-action-'))
  const intent = '55555555-5555-4555-8555-555555555555'
  const lines = `release authorized @osprey/native e2.r8\nintent: ${intent}\nstatus: 0`
  const portal = 'https://packages.ospreylang.dev/packages/@osprey/native/release/'
  const origin = 'https://packages-api.ospreylang.dev'
  function run({ out = lines, code = 0, breaking = 'false', registry = origin, wait } = {}) {
    const directory = mkdtempSync(join(root, 'client-'))
    const client = join(directory, 'osprey-pkg')
    const output = join(directory, '..', 'output')
    const summary = join(directory, '..', 'summary')
    const args = join(directory, '..', 'args')
    for (const path of [output, summary, args]) writeFileSync(path, '')
    writeFileSync(client, '#!/bin/bash\nprintf "%s\\n" "$@" > "$FIXTURE_ARGS"\nprintf "%s\\n" "$FIXTURE_STDOUT"\nexit "$FIXTURE_EXIT"\n', { mode: 0o700 })
    const result = spawnSync('bash', ['-c', publish], {
      encoding: 'utf8',
      env: { ...process.env, OSPREY_PKG_DIR: directory, OSPREY_PKG_BIN: client,
        REGISTRY_ORIGIN: registry, PROJECT_DIR: 'source directory', BREAKING_FLAG: breaking, ...(wait === undefined ? {} : { WAIT_SECONDS: wait }),
        GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, FIXTURE_ARGS: args,
        FIXTURE_STDOUT: out, FIXTURE_EXIT: String(code) }
    })
    assert.ifError(result.error)
    assert.ok(!existsSync(directory), 'the staged client is removed')
    return { status: result.status, outputs: readFileSync(output, 'utf8'),
      summary: readFileSync(summary, 'utf8'), args: readFileSync(args, 'utf8').trimEnd().split('\n') }
  }
  try {
    const firstParty = run({ breaking: 'true' })
    assert.equal(firstParty.status, 0)
    assert.deepEqual(firstParty.args, ['publish', '--ci', '--registry', origin, '--project', 'source directory', '--breaking'])
    assert.equal(firstParty.outputs, `package=@osprey/native\nversion=e2.r8\nintent=${intent}\nreceipt=${portal}?release=${intent}\n`)
    assert.ok(firstParty.summary.includes(`[Open the release receipt](${portal}?release=${intent})`))
    assert.ok(firstParty.summary.includes('[Approvals](https://packages.ospreylang.dev/approvals/)'))
    assert.match(firstParty.summary, /pending collection/i)
    assert.match(firstParty.summary, /not live yet/i)
    assert.doesNotMatch(firstParty.outputs + firstParty.summary, /cosign/i)

    const community = run({ out: lines.replace('@osprey/native', '@demo/one') })
    assert.equal(community.status, 0)
    assert.match(community.outputs, /^package=@demo\/one\nversion=e2\.r8\nintent=/)
    assert.match(community.outputs, /receipt=https:\/\/packages\.ospreylang\.dev\/packages\/@demo\/one\//)
    assert.doesNotMatch(community.outputs + community.summary, /cosign/i)
    const custom = run({ registry: 'https://registry.example.test' })
    assert.equal(custom.status, 0)
    assert.equal(custom.outputs, `package=@osprey/native\nversion=e2.r8\nintent=${intent}\n`)
    assert.equal(custom.summary, '')

    // #214: wait-seconds passes --wait, and a version seen live reports its digest in place of the pending notice.
    const digest = `sha256:${'ab'.repeat(32)}`
    const liveLines = lines.replace('status: 0', `release live @osprey/native e2.r8 ${digest}\nstatus: 0`)
    const live = run({ out: liveLines, wait: '600' })
    assert.equal(live.status, 0)
    assert.deepEqual(live.args, ['publish', '--ci', '--registry', origin, '--project', 'source directory', '--wait', '600'])
    assert.equal(live.outputs, `package=@osprey/native\nversion=e2.r8\nintent=${intent}\nreceipt=${portal}?release=${intent}\ndigest=${digest}\n`)
    assert.equal(run({ out: liveLines, wait: '600', registry: 'http://127.0.0.1:8080' }).outputs, `package=@osprey/native\nversion=e2.r8\nintent=${intent}\ndigest=${digest}\n`)
    assert.equal(live.summary, `### @osprey/native e2.r8 is live\n\nThe registry lists it as \`${digest}\`.\n`)
    assert.deepEqual(run({ wait: '0' }).args, ['publish', '--ci', '--registry', origin, '--project', 'source directory'])
    for (const wait of ['1', '99', '100', '2999', '3599']) assert.deepEqual(run({ wait }).args.slice(-2), ['--wait', wait])
    assert.deepEqual(run({ wait: '3600', breaking: 'true' }).args.slice(-3), ['--breaking', '--wait', '3600'])

    // A refused or late release fails the step and says why in the run summary, with no markup of the registry's.
    const refusedLines = `release authorized @osprey/native e2.r8\nintent: ${intent}\npublish.ci-refused @osprey/native e2.r8: source.tree-\`mismatch\` <b>x</b>\nstatus: 1`
    const refused = run({ out: refusedLines, code: 1, wait: '600' })
    assert.notEqual(refused.status, 0)
    assert.equal(refused.outputs, '')
    assert.equal(refused.summary, '### The release did not go live\n\n`publish.ci-refused @osprey/native e2.r8: source.tree-mismatch bx/b`\n')
    assert.equal(run({ out: refusedLines.replace('ci-refused', 'ci-not-live'), code: 1, wait: '600' }).summary.split('\n')[2].slice(0, 21), '`publish.ci-not-live ')
    assert.equal(run({ out: 'publish.ci-oidc\nstatus: 1', code: 1 }).summary, '')

    for (const [reason, fixture] of [
      ['two live lines', { out: liveLines.replace('status: 0', `release live @osprey/native e2.r8 ${digest}\nstatus: 0`), wait: '600' }],
      ['a malformed live digest', { out: liveLines.replace(digest, 'sha256:xyz'), wait: '600' }],
      ['a negative wait', { wait: '-1' }], ['a wait a second past an hour', { wait: '3601' }], ['a four digit wait past an hour', { wait: '9999' }], ['a wait past an hour', { wait: '36000' }], ['a padded wait', { wait: '060' }], ['a worded wait', { wait: 'ten' }],
      ['nonzero client exit with a success footer', { code: 1 }],
      ['failure footer with a zero client exit', { out: lines.replace('status: 0', 'status: 1') }],
      ['missing footer', { out: lines.split('\n').slice(0, 2).join('\n') }],
      ['duplicate intent', { out: `intent: ${intent}\n${lines}` }],
      ['malformed intent', { out: lines.replace(intent, 'bad-uuid') }],
      ['invalid breaking flag', { breaking: 'yes' }]
    ]) {
      const failed = run(fixture)
      assert.notEqual(failed.status, 0, reason)
      assert.equal(failed.outputs, '', reason)
      assert.equal(failed.summary, '', reason)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('no workflow step can read a persisted GitHub token: every checkout sets persist-credentials: false', () => {
  const dirs = ['.github/workflows', ...readdirSync('.github/actions').map((name) => join('.github/actions', name))]
  const files = dirs.flatMap((dir) => readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).map((f) => join(dir, f)))
  let checkouts = 0
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').replaceAll('\r\n', '\n').split('\n')
    lines.forEach((line, i) => {
      if (!/uses: actions\/checkout@/.test(line)) return
      checkouts += 1
      const indent = line.search(/\S/) + (line.trimStart().startsWith('- ') ? 2 : 0)
      const block = []
      for (const next of lines.slice(i + 1)) {
        if (next.trim() !== '' && next.search(/\S/) <= indent - (next.trimStart().startsWith('- ') ? 0 : 1)) break
        block.push(next)
      }
      assert.ok(block.some((l) => /^\s*persist-credentials: false\s*$/.test(l)), `${file}:${i + 1} checks out with a persisted token`)
    })
  }
  assert.ok(checkouts >= 10, `expected every workflow checkout to be inspected, saw ${checkouts}`)
})

test('dev container shares the Osprey CI image and installs nothing after start [CI-LINUX-SHARED-IMAGE]', () => {
  const cfg = JSON.parse(readFileSync('.devcontainer/devcontainer.json', 'utf8').replace(/^\s*\/\/.*$/gm, ''))
  assert.equal(cfg.image, 'ghcr.io/nimblesite/osprey-devcontainer:amd64')
  assert.ok(cfg.runArgs?.includes('--platform=linux/amd64'))
  for (const hook of ['onCreateCommand', 'updateContentCommand', 'postCreateCommand', 'postStartCommand', 'postAttachCommand']) {
    assert.equal(cfg[hook], undefined, hook)
  }
  assert.deepEqual(Object.keys(cfg.features ?? {}), ['ghcr.io/anthropics/devcontainer-features/claude-code:1.0'])
  const lock = JSON.parse(readFileSync('.devcontainer/devcontainer-lock.json', 'utf8'))
  assert.match(lock.features['ghcr.io/anthropics/devcontainer-features/claude-code:1.0']?.integrity ?? '', /^sha256:/)
  const volumes = cfg.mounts.map((m) => m.match(/target=\/workspace\/([^,]+),type=volume$/)?.[1])
  for (const dir of ['target', 'scripts/node_modules']) assert.ok(volumes.includes(dir), dir)
  assert.equal(cfg.containerEnv?.CLAUDE_CONFIG_DIR, '/home/vscode/.claude')
  assert.ok(cfg.mounts.some((m) => m.includes('target=/home/vscode/.claude,type=volume')))
  const agyEnv = JSON.parse(readFileSync('.agents/environment.json', 'utf8'))
  assert.equal(agyEnv.install, 'bash .devcontainer/setup.sh')
})

test('the cloud registry relay dies with its command and restores the hosts file, as root or through sudo, one run at a time', () => {
  const dir = mkdtempSync(join(tmpdir(), 'registry-relay-'))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  const stub = (name, body) => writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 })
  for (const tool of ['sleep', 'kill', 'flock']) symlinkSync(spawnSync('bash', ['-c', `type -P ${tool}`], { encoding: 'utf8' }).stdout.trim(), join(bin, tool))
  // The relay records its process, then stays until it is signalled; no stub touches the real hosts file.
  stub('socat', 'echo $$ > "$RELAY_DIR/relay"; printf "%s\\n" "$@" > "$RELAY_DIR/arguments"; exec sleep 60')
  stub('id', 'echo "$RELAY_UID"')
  stub('sudo', 'echo "$1" >> "$RELAY_DIR/sudo"; exec "$@"')
  stub('cat', '[[ -s $RELAY_DIR/hosts ]] || echo "10.0.0.1 kept" > "$RELAY_DIR/hosts"; while IFS= read -r line; do echo "$line"; done < "$RELAY_DIR/hosts"')
  stub('tee', '[[ $1 == /etc/hosts ]] || exit 1; while IFS= read -r line; do echo "$line"; done > "$RELAY_DIR/hosts"')
  try {
    for (const uid of ['0', '1000']) for (const status of [0, 7]) {
      const run = spawnSync('/bin/bash', ['scripts/packages/with-registry.sh', '/bin/bash', '-c',
        `while IFS= read -r line; do echo "$line"; done < "$RELAY_DIR/hosts"; exit ${status}`], {
        encoding: 'utf8', timeout: 20_000,
        env: { PATH: bin, TMPDIR: dir, RELAY_DIR: dir, RELAY_UID: uid, CLAUDE_CODE_REMOTE: 'true', HTTPS_PROXY: 'http://user:pass@proxy.test:3128' },
      })
      const relay = Number(readFileSync(join(dir, 'relay'), 'utf8'))
      let alive = true
      try { process.kill(relay, 0) } catch { alive = false }
      if (alive) process.kill(relay)
      assert.equal(run.error, undefined, 'the command\'s output pipe must close with it')
      assert.equal(run.status, status, run.stderr)
      assert.equal(alive, false, `the relay outlived its command (uid ${uid}, exit ${status})`)
      assert.equal(run.stdout, '10.0.0.1 kept\n127.0.0.1 packages-api.ospreylang.dev\n')
      assert.equal(readFileSync(join(dir, 'hosts'), 'utf8'), '10.0.0.1 kept\n')
      assert.match(readFileSync(join(dir, 'arguments'), 'utf8'), /PROXY:proxy\.test:packages-api\.ospreylang\.dev:443,proxyport=3128,proxyauth=user:pass/)
      assert.equal(existsSync(join(dir, 'sudo')), uid !== '0')
    }
    // Two runs at once: the second starts while the first still holds the relay, and outlives it.
    const pair = spawnSync('/bin/bash', ['-c', `one() { /bin/bash scripts/packages/with-registry.sh /bin/bash -c "echo start $1; sleep $2; echo end $1"; }
      one first 1 & sleep 0.5; one second 1; wait`], {
      encoding: 'utf8', timeout: 20_000,
      env: { PATH: bin, TMPDIR: dir, RELAY_DIR: dir, RELAY_UID: '0', CLAUDE_CODE_REMOTE: 'true', HTTPS_PROXY: 'http://proxy.test:3128' },
    })
    assert.equal(pair.status, 0, pair.stderr)
    assert.equal(pair.stdout, 'start first\nend first\nstart second\nend second\n')
    assert.equal(readFileSync(join(dir, 'hosts'), 'utf8'), '10.0.0.1 kept\n', 'overlapping runs leave no hosts line behind')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a suite that stops partway, skips or grows unrecorded fails, whatever its exit code', () => {
  const dir = mkdtempSync(join(tmpdir(), 'registry-suite-'))
  const compiler = join(dir, 'osprey')
  writeFileSync(compiler, '#!/bin/bash\nprintf "%b" "$SUITE_OUTPUT"\nexit "$SUITE_STATUS"\n', { mode: 0o755 })
  const run = (suite, output, status = 0, shard = '') => spawnSync('scripts/packages/run-suite.sh', [compiler, 'test', suite, '--memory=gc'], {
    encoding: 'utf8', env: { ...process.env, SUITE_OUTPUT: output, SUITE_STATUS: String(status), REGISTRY_LIVE_SHARD: shard } })
  const report = (plan, total, passed, failed, skipped) => `ok 1 - one\\n1..${plan}\\n# tests=${total} passed=${passed} failed=${failed} skipped=${skipped}\\n`
  try {
    const good = run('src/manager/core/fixture-check', report(6, 6, 6, 0, 0))
    assert.equal(good.status, 0, good.stderr)
    assert.match(good.stdout, /^ok 1 - one$/m, 'the suite\'s own output passes through')
    assert.equal(run('src/manager/api/tests/live', report(21, 21, 21, 0, 0), 0, 'workflow-and-db').status, 0)
    assert.equal(run('src/manager/core/fixture-check', report(6, 6, 6, 0, 0), 3).status, 3, 'the suite\'s own failure is kept')
    for (const [why, output, shard] of [
      ['stopped before its plan', 'ok 1 - one\\nUnhandled exception:\\n'], ['printed nothing', ''],
      ['lost a test', report(5, 5, 5, 0, 0)], ['gained a test nobody recorded', report(7, 7, 7, 0, 0)],
      ['skipped one', report(6, 6, 5, 0, 1)], ['failed one and still exited 0', report(6, 6, 5, 1, 0)],
      ['ran twice', report(6, 6, 6, 0, 0).repeat(2)], ['ran a shard nobody recorded', report(6, 6, 6, 0, 0), 'other'],
    ]) assert.notEqual(run('src/manager/core/fixture-check', output, 0, shard).status, 0, why)
    assert.equal(run('src/manager/unknown', report(6, 6, 6, 0, 0)).status, 2, 'a suite without a recorded count is refused')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
