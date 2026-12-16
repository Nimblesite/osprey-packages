// Compute the migrator image key and decide whether Deploy may skip Cloud Build
// schema apply because every migration context file and the migrator definition
// match the last applied main migration byte-for-byte. Fails closed.
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { findJob, githubFetch, requireMainPush } from './check-deploy-ci-reuse.mjs';

const SHA_RE = /^[0-9a-f]{40}$/;
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

// Extract the migrator pin variables and build recipe from Makefile so unrelated
// Makefile edits do not force a 3-minute .NET AOT migrator rebuild.
export function extractMigratorSection(makefileText) {
  const lines = makefileText.replaceAll('\r\n', '\n').split('\n');
  const start = lines.findIndex((line) => line.startsWith('REGISTRY_MIGRATOR_REV ='));
  if (start < 0) throw new Error('Makefile is missing REGISTRY_MIGRATOR_REV');
  const out = [];
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i];
    if (i > start && line.startsWith('# _registry-migration-check:')) break;
    out.push(line);
  }
  return out.join('\n');
}

export function migratorKeyFromTexts(makefileText, dockerfileText) {
  return sha256(`${extractMigratorSection(makefileText)}\n---\n${dockerfileText}`).slice(0, 16);
}

export function migrationFingerprint(migrationPaths, filesByPath, migratorKey) {
  const hash = createHash('sha256');
  hash.update(`migrator:${migratorKey}\n`);
  for (const path of [...migrationPaths].sort()) {
    const content = filesByPath[path];
    if (content === undefined) throw new Error(`missing migration file: ${path}`);
    hash.update(`file:${path}\n`);
    hash.update(content);
    hash.update('\n');
  }
  return hash.digest('hex');
}

export async function decideMigrationSkip({
  eventName,
  ref,
  sha,
  repo,
  currentRunId,
  migrationPaths,
  localFiles,
  migratorKey,
  apiJson,
  readFileAtRef,
}) {
  try {
    const invalid = requireMainPush(eventName, ref, sha);
    if (invalid) return { skip: false, reason: invalid };
    if (!Array.isArray(migrationPaths) || migrationPaths.length === 0) {
      return { skip: false, reason: 'empty migration context' };
    }
    const localFp = migrationFingerprint(migrationPaths, localFiles, migratorKey);
    const runsReply = await apiJson(`/repos/${repo}/actions/workflows/pages.yml/runs?branch=main&status=completed&per_page=20`);
    const runs = Array.isArray(runsReply?.workflow_runs) ? runsReply.workflow_runs : [];
    const priorRuns = runs.filter(
      (run) =>
        run &&
        String(run.id) !== String(currentRunId || '') &&
        run.status === 'completed' &&
        run.head_branch === 'main' &&
        run.path === '.github/workflows/pages.yml' &&
        SHA_RE.test(run.head_sha || ''),
    );
    // The newest deploy whose migration job started decides, even if that deploy failed later: the database holds ITS schema.
    let lastDeploy = null;
    for (const run of priorRuns) {
      const job = await findJob(apiJson, repo, run.id, 'Database migration');
      if (!job || job.conclusion === 'skipped') continue;
      if (job.conclusion !== 'success') return { skip: false, reason: `the last migration (deploy ${run.id}) ended ${job.conclusion}` };
      lastDeploy = run;
      break;
    }
    if (!lastDeploy) return { skip: false, reason: 'no prior main deploy with a Database migration found' };

    const lastSha = lastDeploy.head_sha;
    const needed = [...new Set([...migrationPaths, 'Makefile', 'src/manager/ops/Dockerfile.migrator'])];
    const remoteFiles = {};
    for (const path of needed) {
      remoteFiles[path] = await readFileAtRef(path, lastSha);
    }
    const remoteMigratorKey = migratorKeyFromTexts(
      remoteFiles.Makefile.toString('utf8'),
      remoteFiles['src/manager/ops/Dockerfile.migrator'].toString('utf8'),
    );
    const remoteFp = migrationFingerprint(migrationPaths, remoteFiles, remoteMigratorKey);
    if (localFp !== remoteFp) {
      return {
        skip: false,
        lastDeploySha: lastSha,
        reason: `migration inputs changed since deploy ${lastDeploy.id} (${lastSha.slice(0, 8)})`,
      };
    }
    return {
      skip: true,
      lastDeploySha: lastSha,
      reason: `migration inputs and migrator (${migratorKey}) match deploy ${lastDeploy.id} (${lastSha.slice(0, 8)})`,
    };
  } catch (error) {
    return { skip: false, reason: `fail-closed on lookup error: ${error?.message || String(error)}` };
  }
}

async function main() {
  const migrationPaths = (process.env.MIGRATION_CONTEXT || '').trim().split(/\s+/).filter(Boolean);
  const localMakefile = readFileSync('Makefile', 'utf8');
  const localDockerfile = readFileSync('src/manager/ops/Dockerfile.migrator', 'utf8');
  const migratorKey = migratorKeyFromTexts(localMakefile, localDockerfile);
  const localFiles = Object.fromEntries(migrationPaths.map((p) => [p, readFileSync(p)]));
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
  const repo = process.env.GITHUB_REPOSITORY || '';
  const decision = await decideMigrationSkip({
    eventName: process.env.GITHUB_EVENT_NAME,
    ref: process.env.GITHUB_REF,
    sha: process.env.GITHUB_SHA,
    repo,
    currentRunId: process.env.GITHUB_RUN_ID,
    migrationPaths,
    localFiles,
    migratorKey,
    apiJson: async (path) => (await githubFetch(path, token, 'application/vnd.github+json')).json(),
    readFileAtRef: async (path, ref) =>
      Buffer.from(
        await (
          await githubFetch(
            `/repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`,
            token,
            'application/vnd.github.raw+json',
          )
        ).arrayBuffer(),
      ),
  });
  console.log(`migrator_key=${migratorKey}; ${decision.reason}`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `migrator_key=${migratorKey}\nskip_migration=${decision.skip ? 'true' : 'false'}\n`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
