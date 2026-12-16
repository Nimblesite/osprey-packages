// Decide whether Deploy on main may skip re-running .github/workflows/ci.yml.
// Fails closed: skips ONLY on push to refs/heads/main when the merged commit's
// git tree SHA is bit-for-bit identical to the merged PR head's git tree SHA
// and .github/workflows/ci.yml (event=pull_request) passed on that exact PR head SHA
// with a completed successful 'CI' gate job.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SHA_RE = /^[0-9a-f]{40}$/;

// True when `moduleUrl` is the script node was asked to run (not an import).
export function isDirectRun(moduleUrl) {
  return !!process.argv[1] && pathToFileURL(process.argv[1]).href === moduleUrl;
}

export function requireMainPush(eventName, ref, sha) {
  if (eventName !== 'push') return `event is ${eventName || 'unknown'}, not push`;
  if (ref !== 'refs/heads/main') return `ref is ${ref || 'unknown'}, not refs/heads/main`;
  if (!SHA_RE.test(sha || '')) return 'invalid commit SHA';
  return '';
}

export async function findJob(apiJson, repo, runId, jobName) {
  const jobsReply = await apiJson(`/repos/${repo}/actions/runs/${runId}/jobs?per_page=100`);
  const jobs = Array.isArray(jobsReply?.jobs) ? jobsReply.jobs : [];
  return jobs.find((job) => job?.name === jobName && job.status === 'completed') || null;
}

export async function decideCiReuse({ eventName, ref, sha, repo, api }) {
  try {
    const invalid = requireMainPush(eventName, ref, sha);
    if (invalid) return { skip: false, reason: invalid };
    if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return { skip: false, reason: 'invalid repository' };

    const pulls = await api(`/repos/${repo}/commits/${sha}/pulls`);
    if (!Array.isArray(pulls)) return { skip: false, reason: 'pull request lookup returned non-array' };
    const matched = pulls.filter(
      (pr) =>
        pr &&
        pr.state === 'closed' &&
        Boolean(pr.merged_at) &&
        pr.merge_commit_sha === sha &&
        pr.base?.ref === 'main' &&
        pr.base?.repo?.full_name === repo &&
        SHA_RE.test(pr.head?.sha || ''),
    );
    if (matched.length !== 1) {
      return { skip: false, reason: `expected 1 merged main PR for ${sha}, found ${matched.length}` };
    }
    const pr = matched[0];
    const [mergedCommit, prHeadCommit] = await Promise.all([
      api(`/repos/${repo}/git/commits/${sha}`),
      api(`/repos/${repo}/git/commits/${pr.head.sha}`),
    ]);
    const mergedTree = mergedCommit?.tree?.sha;
    const prHeadTree = prHeadCommit?.tree?.sha;
    if (!SHA_RE.test(mergedTree || '') || !SHA_RE.test(prHeadTree || '')) {
      return { skip: false, reason: 'could not resolve commit tree SHAs' };
    }
    if (mergedTree !== prHeadTree) {
      return {
        skip: false,
        reason: `merged tree ${mergedTree} differs from PR #${pr.number} head tree ${prHeadTree}`,
      };
    }

    const runsReply = await api(
      `/repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${pr.head.sha}&event=pull_request&per_page=100`,
    );
    const runs = Array.isArray(runsReply?.workflow_runs) ? runsReply.workflow_runs : [];
    const passing = runs.filter(
      (run) =>
        run &&
        run.head_sha === pr.head.sha &&
        run.event === 'pull_request' &&
        run.path === '.github/workflows/ci.yml' &&
        run.status === 'completed' &&
        run.conclusion === 'success' &&
        run.repository?.full_name === repo,
    );
    for (const run of passing) {
      if ((await findJob(api, repo, run.id, 'CI'))?.conclusion === 'success') {
        return {
          skip: true,
          runId: String(run.id),
          prNumber: pr.number,
          treeSha: mergedTree,
          reason: `reusing passing PR #${pr.number} CI run ${run.id} for identical git tree ${mergedTree}`,
        };
      }
    }
    return { skip: false, reason: `no passing ci.yml pull_request run with green CI gate for PR #${pr.number} head ${pr.head.sha}` };
  } catch (error) {
    return { skip: false, reason: `fail-closed on lookup error: ${error?.message || String(error)}` };
  }
}

export async function githubFetch(path, token, accept = 'application/vnd.github+json') {
  const headers = {
    Accept: accept,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'osprey-packages-deploy',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`https://api.github.com${path}`, { headers, signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`GitHub API ${path} answered ${response.status}`);
  return response;
}

async function main() {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
  const decision = await decideCiReuse({
    eventName: process.env.GITHUB_EVENT_NAME,
    ref: process.env.GITHUB_REF,
    sha: process.env.GITHUB_SHA,
    repo: process.env.GITHUB_REPOSITORY,
    api: async (path) => (await githubFetch(path, token)).json(),
  });
  console.log(decision.reason);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `skip_audit=${decision.skip ? 'true' : 'false'}\nrun_id=${decision.skip ? decision.runId : ''}\n`,
    );
  }
}

if (isDirectRun(import.meta.url)) await main();
