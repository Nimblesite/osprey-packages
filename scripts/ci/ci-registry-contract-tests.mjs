// The package registry's contracts: its security suites gate CI and local
// tests with a real uv, each app has one memory strategy (client GC, APIs ARC,
// WASM ARC) that every build, suite and hunt uses, and nested compiler invocations keep
// the selected compiler and strategy over stale inherited E2E context.
// Run from the repository root:
//   node --test scripts/ci/ci-registry-contract-tests.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const workflow = '.github/workflows/ci.yml'
const recipes = 'Makefile'

// One job's block of the workflow, and one make target's commands, read as text.
const job = (name) => readFileSync(workflow, 'utf8').replaceAll('\r\n', '\n').split(/(?=^  [\w-]+:\s*$)/m)
  .find((block) => block.startsWith(`  ${name}:`)) ?? ''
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
  assert.ok(available < registry.indexOf('make _test_${{ matrix.group }}'), 'uv must be installed before package tests')
  assert.ok(makeRecipe('ci').includes('$(MAKE) _test_registry REGISTRY_COVERAGE=target/coverage'))
}

const cliSuites = ['core/fixture-check', 'cli/tests', 'core/tests', 'cli/e2e']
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
const suiteGroups = ['_test_cli', '_test_api', '_test_web']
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
    const build = job('build')
    const hosted = job('test-hosted')
    assert.match(build, /_registry-website-fixture _registry-migration-tool/)
    assert.match(build, /target\/registry-site-build\/hosted-fixture\//)
    assert.match(hosted, /needs: \[build\]\n/, "tests start on the build; the final CI gate still requires analysis")
    const restoreBinaries = hosted.indexOf('chmod u+x target/osprey-pkg target/registry-tools/*/bin/DataProviderMigrate')
    assert.ok(restoreBinaries >= 0 && restoreBinaries < hosted.indexOf('make _registry-integration-verify'))
    assert.doesNotMatch(hosted, /registry-website-fixture|_registry-migration-tool/)
    assert.match(job('ci'), /needs: \[analysis, build, test, proofs, test-hosted, coverage\]/)
    assert.match(job('ci'), /if: always\(\)/)
  })

  test('phase 1 gates analysis: warnings are errors, sources are formatted, duplication stays under 3%', () => {
    const analysis = job('analysis')
    assert.ok(analysis.includes('run: make _lint'), 'phase 1 analysis gates lint')
    assert.doesNotMatch(analysis, /needs:/, 'analysis runs beside the build in phase 1')
    assert.doesNotMatch(job('build'), /needs:/, 'the build runs beside analysis in phase 1')
    const lint = makeRecipe('_lint').join('\n')
    for (const gate of ['$(LINT_PROJECT)', 'fmt --check src/manager', 'scripts/deslop.sh']) assert.ok(lint.includes(gate), gate)
    const project = readFileSync(recipes, 'utf8').match(/^LINT_PROJECT = (.*)$/m)?.[1] ?? ''
    for (const mode of ['--check --warnings-as-errors', '[ -z "$$out" ]']) assert.ok(project.includes(mode), `every project fails on any diagnostic: ${mode}`)
    assert.doesNotMatch(lint + project, /-d "?\$\$1\/src/, 'no project is skipped')
    assert.match(readFileSync('.deslop.toml', 'utf8'), /max_duplication_percent = 3\.0/)
    assert.doesNotMatch(readFileSync('Makefile', 'utf8'), /--no-warnings/, 'no build silences warnings')
  })

  test('release proofs gate phase 1; osprey hunt stays a local target until the toolchain ships its KLEE runtime', () => {
    const proofs = job('proofs')
    assert.doesNotMatch(proofs, /needs:/)
    assert.ok(proofs.includes('make _release-proofs'))
    assert.match(job('ci'), /needs\.proofs\.result/)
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
    assert.match(registry, /group: \[cli, api, web\]/)
    assert.deepEqual(makeRecipe('_test_registry'), [], '_test_registry only orders the groups')
    assert.match(readFileSync(recipes, 'utf8'), /^_test_registry: _test_cli _test_api _test_web$/m)
    const coverage = job('coverage')
    assert.match(coverage, /needs: \[test, test-hosted\]/)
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
    assert.ok(registry.includes('make _test_${{ matrix.group }} REGISTRY_COVERAGE=target/coverage'))
    assertRealUv(registry)
    const commands = suiteCommands()
    assert.ok(makeRecipe('_test_cli').includes('$(MAKE) _package-hashing'), 'allocation-free hashing runs with the client group')
    for (const script of ['publication', 'interruption']) assert.match(commands.join('\n'), new RegExp(`OSPREY_PACKAGE_CLIENT=.*target/osprey-pkg.*python3 scripts/packages/test-package-${script}\\.py`))
    for (const suite of registrySuites) {
      assert.ok(commands.includes(`$(OSPREY) test src/manager/${suite} --memory=$(${variableOf(suite)}) $(call registry_coverage,${suite.replaceAll('/', '-')})`), suite)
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
  const deploy = readFileSync('.github/workflows/pages.yml', 'utf8')
  const probe = deploy.match(/id: catalog-smoke\n        run: \|\n((?: {10}[^\n]+\n)+)/)?.[1]
  assert.ok(probe, 'the deploy workflow must probe the public catalog')
  assert.ok(deploy.indexOf('id: catalog-smoke') > deploy.indexOf('run: scripts/packages/roll-registry-image.sh'))
  const curl = `curl() {
    [[ "$*" == *"--fail"* && "$*" == *"https://packages-api.ospreylang.dev/v1/packages"* &&
       "$*" == *"Cookie: registry-deploy-probe=1"* ]] || return 90
    printf '%s' "$FIXTURE_REPLY"
    return "$FIXTURE_EXIT"
  }`
  const check = (body, status = 0) => spawnSync('bash', ['-euo', 'pipefail', '-c', curl + '\n' + probe], {
    env: { ...process.env, FIXTURE_REPLY: body, FIXTURE_EXIT: String(status) }
  }).status
  assert.equal(check('{"packages":[]}'), 0)
  for (const body of ['{"code":"registry.not-ready"}', '[]', '{"packages":null}', '<html>', '{"packages":[]} {}']) {
    assert.notEqual(check(body), 0, body)
  }
  assert.notEqual(check('{"packages":[]}', 22), 0, 'HTTP failure must fail the step even with a valid body')
})
