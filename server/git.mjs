// What a session leaves behind in its checkout: uncommitted files, commits not pushed, and the
// pull request of its branch with the state of its checks. Local facts come from git, the pull
// request from the GitHub CLI (gh) when it is installed and signed in. Both are cached.
import fs from 'node:fs';
import { execFile } from 'node:child_process';

const run = (exec, cmd, args, timeout, cwd) => new Promise((resolve) => {
  exec(cmd, args, cwd ? { timeout, cwd } : { timeout }, (err, out) => resolve(err ? null : String(out)));
});

/** Parses `git status --porcelain=v2 --branch`. */
export function parseStatus(out) {
  const st = { dirty: 0, ahead: 0, behind: 0, upstream: false };
  for (const line of String(out || '').split('\n')) {
    if (line.startsWith('# branch.upstream')) st.upstream = true;
    else if (line.startsWith('# branch.ab')) { const m = line.match(/\+(\d+) -(\d+)/); if (m) { st.ahead = Number(m[1]); st.behind = Number(m[2]); } }
    else if (line && !line.startsWith('#')) st.dirty += 1;
  }
  return st;
}

/** One word for a pull request's checks: fail, pending, pass or '' (none). */
export function checksOf(rollup) {
  const list = Array.isArray(rollup) ? rollup : [];
  const of = (c) => String(c.conclusion || c.state || c.status || '').toUpperCase();
  if (list.some((c) => ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(of(c)))) return 'fail';
  if (list.some((c) => ['PENDING', 'IN_PROGRESS', 'QUEUED', 'EXPECTED', 'WAITING', 'REQUESTED', ''].includes(of(c)))) return 'pending';
  return list.length ? 'pass' : '';
}

export function parsePr(out) {
  try {
    const j = JSON.parse(out);
    if (!j?.number) return null;
    return { number: j.number, state: j.isDraft && j.state === 'OPEN' ? 'DRAFT' : j.state, checks: checksOf(j.statusCheckRollup), url: j.url || '' };
  } catch { return null; }
}

// launchd starts the server without Homebrew on its PATH
export const findGh = (exists = fs.existsSync) => ['/opt/homebrew/bin/gh', '/usr/local/bin/gh'].find((p) => exists(p)) || 'gh';

/**
 * (cwd, branch) => { dirty, ahead, behind, pr } or null outside a repository. The pull request
 * is only looked up for a branch that has an upstream.
 */
export function makeGitState({ exec = execFile, gh = findGh(), ttl = 20e3, prTtl = 120e3, now = Date.now } = {}) {
  const local = new Map(), prs = new Map();
  const cached = async (map, key, life, load) => {
    const hit = map.get(key);
    if (hit && now() - hit.at < life) return hit.value;
    const value = await load();
    map.set(key, { at: now(), value });
    return value;
  };
  return async (cwd, branch) => {
    const st = await cached(local, cwd, ttl, async () => {
      const out = await run(exec, 'git', ['-C', cwd, 'status', '--porcelain=v2', '--branch'], 3000);
      return out === null ? null : parseStatus(out);
    });
    if (!st) return null;
    const pr = branch && st.upstream
      ? await cached(prs, `${cwd}\n${branch}`, prTtl, async () => parsePr(await run(exec, gh, ['pr', 'view', branch, '--json', 'number,state,isDraft,url,statusCheckRollup'], 8000, cwd)))
      : null;
    return { dirty: st.dirty, ahead: st.ahead, behind: st.behind, pr };
  };
}
