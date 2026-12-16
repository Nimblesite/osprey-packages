// Unit tests for deploy CI-reuse, migration-skip, and per-suite CI time budgets.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { decideCiReuse } from './check-deploy-ci-reuse.mjs';
import { decideMigrationSkip, extractMigratorSection, migratorKeyFromTexts } from './check-deploy-migration-skip.mjs';

const REPO = 'Nimblesite/osprey-packages';
const MERGED_SHA = '1'.repeat(40);
const PR_HEAD_SHA = '2'.repeat(40);
const TREE_A = 'a'.repeat(40);
const TREE_B = 'b'.repeat(40);
const LAST_SHA = '3'.repeat(40);

const makePr = (number = 230) => ({
  number,
  state: 'closed',
  merged_at: '2026-12-16T08:00:00Z',
  merge_commit_sha: MERGED_SHA,
  base: { ref: 'main', repo: { full_name: REPO } },
  head: { sha: PR_HEAD_SHA },
});

const makeCiRun = (overrides = {}) => ({
  id: 999001,
  head_sha: PR_HEAD_SHA,
  event: 'pull_request',
  path: '.github/workflows/ci.yml',
  status: 'completed',
  conclusion: 'success',
  repository: { full_name: REPO },
  ...overrides,
});

function makeCiApi({ prTree = TREE_A, mergedTree = TREE_A, pulls = [makePr()], runs = [makeCiRun()], gateConclusion = 'success', throwOn } = {}) {
  return async (path) => {
    if (throwOn && path.includes(throwOn)) throw new Error('simulated API failure');
    if (path === `/repos/${REPO}/commits/${MERGED_SHA}/pulls`) return pulls;
    if (path === `/repos/${REPO}/git/commits/${MERGED_SHA}`) return { tree: { sha: mergedTree } };
    if (path === `/repos/${REPO}/git/commits/${PR_HEAD_SHA}`) return { tree: { sha: prTree } };
    if (path.startsWith(`/repos/${REPO}/actions/workflows/ci.yml/runs?`)) return { workflow_runs: runs };
    if (path.startsWith(`/repos/${REPO}/actions/runs/`)) return { jobs: [{ name: 'CI', status: 'completed', conclusion: gateConclusion }] };
    throw new Error(`unexpected API path: ${path}`);
  };
}

test('deploy skips re-running CI only when merged tree matches passing PR CI tree', async () => {
  const base = { eventName: 'push', ref: 'refs/heads/main', sha: MERGED_SHA, repo: REPO };
  const reuse = await decideCiReuse({ ...base, api: makeCiApi() });
  assert.deepEqual([reuse.skip, reuse.runId, reuse.treeSha], [true, '999001', TREE_A]);

  // Mismatched git tree MUST run full CI.
  const mismatch = await decideCiReuse({ ...base, api: makeCiApi({ mergedTree: TREE_A, prTree: TREE_B }) });
  assert.equal(mismatch.skip, false);
  assert.match(mismatch.reason, /differs/);

  const refusals = [
    ['workflow_dispatch', { eventName: 'workflow_dispatch', api: makeCiApi() }],
    ['non-main', { ref: 'refs/heads/feat', api: makeCiApi() }],
    ['direct push', { api: makeCiApi({ pulls: [] }) }],
    ['ambiguous PRs', { api: makeCiApi({ pulls: [makePr(1), makePr(2)] }) }],
    ['failed run', { api: makeCiApi({ runs: [makeCiRun({ conclusion: 'failure' })] }) }],
    ['wrong workflow', { api: makeCiApi({ runs: [makeCiRun({ path: '.github/workflows/other.yml' })] }) }],
    ['failed CI gate job', { api: makeCiApi({ gateConclusion: 'failure' }) }],
    ['API failure', { api: makeCiApi({ throwOn: '/pulls' }) }],
  ];
  for (const [label, opts] of refusals) {
    assert.equal((await decideCiReuse({ ...base, ...opts })).skip, false, `must run full CI on ${label}`);
  }
});

test('deploy skips database migration only when context and migrator match last successful deploy', async () => {
  const makefile = 'REGISTRY_MIGRATOR_REV = abc\nREGISTRY_MIGRATOR_SHA256 = def\n# _registry-migration-check:\nother\n';
  const dockerfile = 'FROM sdk\nRUN make _registry-migration-tool\n';
  const key = migratorKeyFromTexts(makefile, dockerfile);
  assert.equal(key.length, 16);
  assert.equal(migratorKeyFromTexts(makefile + 'UNRELATED = 1\n', dockerfile), key);
  assert.notEqual(migratorKeyFromTexts(makefile.replace('abc', 'xyz'), dockerfile), key);
  assert.match(extractMigratorSection(makefile), /REGISTRY_MIGRATOR_REV = abc/);

  const schemaPath = 'src/manager/ops/supabase/migrations/schema.yaml';
  const paths = [schemaPath, 'src/manager/ops/cloudbuild-migrate.yaml'];
  const localFiles = { [schemaPath]: Buffer.from('tables: []\n'), 'src/manager/ops/cloudbuild-migrate.yaml': Buffer.from('steps: []\n') };
  const makeRemote = (overrides = {}) => {
    const files = { ...localFiles, Makefile: Buffer.from(makefile), 'src/manager/ops/Dockerfile.migrator': Buffer.from(dockerfile), ...overrides };
    return async (path, ref) => {
      if (ref !== LAST_SHA) return Buffer.from('another schema');
      if (!(path in files)) throw new Error('missing');
      return files[path];
    };
  };
  const makeApi = (dbConclusion = 'success') => async (path) => {
    if (path.includes('/workflows/pages.yml/runs')) {
      return {
        workflow_runs: [
          { id: 100, status: 'in_progress', conclusion: null, head_branch: 'main', path: '.github/workflows/pages.yml', head_sha: MERGED_SHA },
          { id: 99, status: 'completed', conclusion: 'success', head_branch: 'main', path: '.github/workflows/pages.yml', head_sha: LAST_SHA },
        ],
      };
    }
    return { jobs: [{ name: 'Database migration', status: 'completed', conclusion: dbConclusion }] };
  };

  // A deploy that failed after (or inside) its migration left the database on ITS schema, not the last green deploy's.
  const afterNewer = (dbConclusion) => async (path) => {
    if (!path.includes('/workflows/pages.yml/runs')) {
      return { jobs: [{ name: 'Database migration', status: 'completed', conclusion: path.includes('/runs/98/') ? dbConclusion : 'success' }] };
    }
    const green = (await makeApi()(path)).workflow_runs;
    if (path.includes('status=success')) return { workflow_runs: green };
    return { workflow_runs: [{ ...green[1], id: 98, conclusion: 'failure', head_sha: '4'.repeat(40) }, ...green] };
  };

  const base = {
    eventName: 'push', ref: 'refs/heads/main', sha: MERGED_SHA, repo: REPO, currentRunId: 100,
    migrationPaths: paths, localFiles, migratorKey: key, apiJson: makeApi(), readFileAtRef: makeRemote(),
  };
  assert.equal((await decideMigrationSkip(base)).skip, true);
  for (const [label, overrides] of [
    ['schema.yaml changed', { readFileAtRef: makeRemote({ [schemaPath]: Buffer.from('tables: [a]\n') }) }],
    ['Dockerfile.migrator changed', { readFileAtRef: makeRemote({ 'src/manager/ops/Dockerfile.migrator': Buffer.from('FROM sdk2\n') }) }],
    ['Makefile migrator pin changed', { readFileAtRef: makeRemote({ Makefile: Buffer.from(makefile.replace('abc', 'zzz')) }) }],
    ['workflow_dispatch', { eventName: 'workflow_dispatch' }],
    ['prior DB job failed', { apiJson: makeApi('failure') }],
    ['newest deploy changed the database, then failed', { apiJson: afterNewer('success') }],
    ['newest migration failed part-way', { apiJson: afterNewer('failure') }],
    ['newest migration was cancelled', { apiJson: afterNewer('cancelled') }],
  ]) {
    assert.equal((await decideMigrationSkip({ ...base, ...overrides })).skip, false, `must run migration on ${label}`);
  }
});

test('run-with-budget.sh passes within budget and fails on overrun or command failure', () => {
  const ok = spawnSync('bash', ['scripts/packages/run-with-budget.sh', 'fast', '10', '--', 'true'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /\[budget\] fast: \d+s \/ 10s/);

  const slow = spawnSync('bash', ['scripts/packages/run-with-budget.sh', 'slow', '1', '--', 'sleep', '2'], { encoding: 'utf8' });
  assert.notEqual(slow.status, 0);
  assert.match(slow.stderr, /exceeded CI time budget/);

  const failed = spawnSync('bash', ['scripts/packages/run-with-budget.sh', 'broken', '10', '--', 'sh', '-c', 'exit 7'], { encoding: 'utf8' });
  assert.equal(failed.status, 7);
});
