// Token use per Claude profile and per project, summed from the transcripts of the last day
// (sessions and their subagents). Tokens are input + cache writes + output; cache reads are left
// out. This is the machine's own count: how much of a subscription limit that is, only Claude
// Code itself knows.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Transcript folders: ~/.claude/projects is "main", ~/.claude-profiles/<name>/projects is <name>. */
export function profileRoots(home = os.homedir()) {
  const candidates = [{ profile: 'main', dir: path.join(home, '.claude', 'projects') }];
  try { for (const name of fs.readdirSync(path.join(home, '.claude-profiles'))) candidates.push({ profile: name, dir: path.join(home, '.claude-profiles', name, 'projects') }); } catch {}
  const seen = new Set(), roots = [];
  for (const c of candidates) {
    let real;
    try { real = fs.realpathSync(c.dir); } catch { continue; }
    if (seen.has(real)) continue; // a profile that links to another one counts once
    seen.add(real);
    roots.push({ profile: c.profile, dir: real });
  }
  return roots;
}

const readdir = (dir) => fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
const mtime = (file) => fs.promises.stat(file).then((s) => s.mtimeMs, () => 0);

/** Transcripts under one root that were written since `since`, subagent transcripts included. */
export async function recentTranscripts(dir, since) {
  const out = [];
  for (const project of await readdir(dir)) {
    if (!project.isDirectory()) continue;
    const pdir = path.join(dir, project.name);
    for (const entry of await readdir(pdir)) {
      const file = path.join(pdir, entry.name);
      if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        if (await mtime(file) >= since) out.push(file);
      } else if (entry.isDirectory()) {
        for (const sub of await readdir(path.join(file, 'subagents'))) {
          const sfile = path.join(file, 'subagents', sub.name);
          if (sub.isFile() && sub.name.endsWith('.jsonl') && await mtime(sfile) >= since) out.push(sfile);
        }
      }
    }
  }
  return out;
}

export const startOfDay = (now) => { const d = new Date(now); d.setHours(0, 0, 0, 0); return d.getTime(); };

/**
 * { profiles: { <name>: { h5, day } }, projects: { <name>: day } } in tokens. h5 is the last five
 * hours, day is since midnight. `projectOf(cwd)` names the project of a folder.
 */
export async function scanUsage({ roots, transcripts, now = Date.now(), projectOf = async (cwd) => path.basename(cwd || '') }) {
  const day = startOfDay(now), h5 = now - 5 * 3600e3;
  const since = Math.min(day, h5);
  const usage = { profiles: {}, projects: {} };
  for (const { profile, dir } of roots) {
    const p = usage.profiles[profile] = { h5: 0, day: 0 };
    for (const file of await recentTranscripts(dir, since)) {
      const u = await transcripts.usage(file);
      if (!u) continue;
      let today = 0;
      for (const [at, tokens] of u.buckets) {
        if (at >= h5) p.h5 += tokens;
        if (at >= day) today += tokens;
      }
      p.day += today;
      if (today) { const name = (await projectOf(u.cwd)) || '?'; usage.projects[name] = (usage.projects[name] || 0) + today; }
    }
  }
  return usage;
}
