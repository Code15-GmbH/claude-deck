import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';
import { profileRoots, recentTranscripts, scanUsage, startOfDay } from '../server/usage.mjs';
import { createTranscripts } from '../server/transcript.mjs';

let home;
beforeEach(() => { home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'deck-usage-'))); });
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const NOW = new Date(2026, 11, 28, 15, 0, 0).getTime();
const line = (ms, id, out, cwd = '/code/app') => JSON.stringify({ type: 'assistant', timestamp: new Date(ms).toISOString(), cwd, message: { id, usage: { output_tokens: out }, content: [] } }) + '\n';
const put = (file, text, mtime = NOW) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); fs.utimesSync(file, new Date(mtime), new Date(mtime)); };

test('profileRoots: main plus named profiles, a linked profile counts once, missing ones are left out', () => {
  assert.deepEqual(profileRoots(home), []);
  fs.mkdirSync(path.join(home, '.claude', 'projects'), { recursive: true });
  fs.mkdirSync(path.join(home, '.claude-profiles', 'planni', 'projects'), { recursive: true });
  fs.mkdirSync(path.join(home, '.claude-profiles', 'belege'), { recursive: true });
  fs.symlinkSync(path.join(home, '.claude', 'projects'), path.join(home, '.claude-profiles', 'belege', 'projects'));
  fs.mkdirSync(path.join(home, '.claude-profiles', 'empty'));
  assert.deepEqual(profileRoots(home), [
    { profile: 'main', dir: path.join(home, '.claude', 'projects') },
    { profile: 'planni', dir: path.join(home, '.claude-profiles', 'planni', 'projects') },
  ]);
  assert.ok(Array.isArray(profileRoots()));
});

test('recentTranscripts finds session and subagent transcripts written since a time', async () => {
  const root = path.join(home, 'projects');
  put(path.join(root, 'p1', 'a.jsonl'), '');
  put(path.join(root, 'p1', 'old.jsonl'), '', NOW - 2 * 86400e3);
  put(path.join(root, 'p1', 'a', 'subagents', 'agent-1.jsonl'), '');
  put(path.join(root, 'p1', 'a', 'subagents', 'agent-1.meta.json'), '{}');
  put(path.join(root, 'p1', 'a', 'subagents', 'agent-old.jsonl'), '', NOW - 2 * 86400e3);
  put(path.join(root, 'p1', 'a', 'tool-results', 'x.txt'), '');
  put(path.join(root, 'stray.jsonl'), '');
  const found = await recentTranscripts(root, NOW - 86400e3);
  assert.deepEqual(found.map((f) => path.relative(root, f)).sort(), ['p1/a.jsonl', 'p1/a/subagents/agent-1.jsonl']);
  assert.deepEqual(await recentTranscripts(path.join(home, 'nope'), 0), []);
});

test('scanUsage sums the last five hours and the day per profile, and the day per project', async () => {
  const main = path.join(home, 'main'), planni = path.join(home, 'planni');
  put(path.join(main, 'p', 's.jsonl'), line(NOW - 10 * 60e3, 'a', 100) + line(NOW - 7 * 3600e3, 'b', 1000) + line(NOW - 20 * 3600e3, 'c', 5000));
  put(path.join(main, 'p', 's', 'subagents', 'agent-1.jsonl'), line(NOW - 5 * 60e3, 'd', 10, '/code/other'));
  put(path.join(planni, 'q', 't.jsonl'), line(NOW - 60e3, 'e', 7, ''));
  put(path.join(planni, 'q', 'bad.jsonl'), 'x');
  const transcripts = createTranscripts({ now: () => NOW });
  const roots = [{ profile: 'main', dir: main }, { profile: 'planni', dir: planni }, { profile: 'gone', dir: path.join(home, 'gone') }];
  const usage = await scanUsage({ roots, transcripts, now: NOW });
  assert.deepEqual(usage.profiles, { main: { h5: 110, day: 1110 }, planni: { h5: 7, day: 7 }, gone: { h5: 0, day: 0 } });
  assert.deepEqual(usage.projects, { app: 1100, other: 10, '?': 7 }); // yesterday's 5000 count nowhere

  const named = await scanUsage({ roots: roots.slice(0, 1), transcripts, now: NOW, projectOf: async () => 'repo' });
  assert.deepEqual(named.projects, { repo: 1110 });
  // a transcript that cannot be read is skipped
  const broken = await scanUsage({ roots: roots.slice(0, 1), transcripts: { usage: async () => null }, now: NOW });
  assert.deepEqual(broken, { profiles: { main: { h5: 0, day: 0 } }, projects: {} });
  assert.equal(startOfDay(NOW), new Date(2026, 11, 28).getTime());
  assert.ok((await scanUsage({ roots: [], transcripts })).profiles);
});
