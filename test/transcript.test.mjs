import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';
import { applyEntry, BUCKET_MS, createSubagents, createTranscripts, endsWithQuestion, summarize, toolDetail } from '../server/transcript.mjs';
import { endsWithQuestion as hookRule } from '../hook/hook-lib.mjs';

let tmp;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-transcript-')); });
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const T0 = Date.parse('2026-12-28T10:00:00Z');
const at = (min) => new Date(T0 + min * 60e3).toISOString();
const assistant = (min, id, content, usage = { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 1000, output_tokens: 20 }, extra = {}) =>
  ({ type: 'assistant', timestamp: at(min), cwd: '/code/app', message: { id, model: 'claude-x', usage, content }, ...extra });
const user = (min, content, extra = {}) => ({ type: 'user', timestamp: at(min), message: { role: 'user', content }, ...extra });
const write = (file, entries, append = false) => fs[append ? 'appendFileSync' : 'writeFileSync'](file, entries.map((e) => (typeof e === 'string' ? e : JSON.stringify(e)) + '\n').join(''));

test('endsWithQuestion looks at the last line only, through markdown, and matches the hook', () => {
  for (const rule of [endsWithQuestion, hookRule]) {
    assert.equal(rule('Fertig.\n\n**Soll ich das auch pushen?**'), true);
    assert.equal(rule('Was nun? Ich habe es so gelöst.'), false);
    assert.equal(rule('Passt das so? \n'), true);
    assert.equal(rule(''), false);
    assert.equal(rule(undefined), false);
  }
});

test('toolDetail picks what is worth showing per tool', () => {
  assert.deepEqual(toolDetail('Bash', { command: 'npm  test', description: 'Run tests' }), { label: 'Run tests', detail: 'npm test' });
  assert.deepEqual(toolDetail('Edit', { file_path: '/code/app/src/store.mjs' }), { label: 'store.mjs', detail: '/code/app/src/store.mjs' });
  assert.deepEqual(toolDetail('NotebookEdit', { notebook_path: '/n/a.ipynb' }), { label: 'a.ipynb', detail: '/n/a.ipynb' });
  assert.deepEqual(toolDetail('Grep', { pattern: 'TODO' }), { label: 'TODO', detail: 'TODO' });
  assert.deepEqual(toolDetail('Agent', { description: 'Review', prompt: 'long' }), { label: 'Review', detail: 'Review' });
  assert.deepEqual(toolDetail('mcp__x__y'), { label: '', detail: '' });
  assert.equal(toolDetail('Bash', { command: 'x'.repeat(400) }).detail.length, 300);
});

test('a turn: tool asked, started, finished, answer with a question, next prompt', async () => {
  const file = path.join(tmp, 's.jsonl');
  const tr = createTranscripts({ now: () => T0 });
  assert.equal(await tr.read(file), null); // not there yet

  write(file, [
    user(0, 'bau das'),
    assistant(1, 'm1', [{ type: 'thinking', thinking: '…' }]),
    assistant(1, 'm1', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test', description: 'Run tests' } }]),
    '{"type":"api-request-blob","big":"not parsed"}',
    'not json at all "type":"user"',
  ]);
  let s = await tr.read(file);
  assert.deepEqual(s.tool, { name: 'Bash', label: 'Run tests', detail: 'npm test', state: 'ask' });
  assert.equal(s.context, 1015);
  assert.equal(s.model, 'claude-x');
  assert.equal(s.activityAt, T0 + 60e3);
  assert.equal(s.asks, false);

  write(file, [{ type: 'call-started', timestamp: at(2), toolUseId: 't1', name: 'Bash' }, { type: 'call-started', toolUseId: 'unknown' }], true);
  assert.equal((await tr.read(file)).tool.state, 'run');

  write(file, [
    user(3, [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }]),
    assistant(4, 'm2', [{ type: 'text', text: 'Tests grün.\n\nSoll ich committen?' }, { type: 'text', text: '  ' }]),
  ], true);
  s = await tr.read(file);
  assert.equal(s.tool.state, 'done');
  assert.equal(s.asks, true);
  assert.equal(s.interruptedAt, 0);

  write(file, [user(5, [{ type: 'text', text: 'ja' }])], true);
  s = await tr.read(file);
  assert.equal(s.asks, false);
  assert.equal(s.tool, null);
  assert.equal(tr.size, 1);
});

test('interrupt, meta lines and sidechains', () => {
  const st = { offset: 0, seen: new Set(), buckets: new Map(), cwd: '', model: '', context: 0, lastText: '', interruptedAt: 0, pending: new Map(), lastTool: null, activityAt: 0 };
  applyEntry(st, null);
  applyEntry(st, { type: 'user', timestamp: at(0) }); // no message
  applyEntry(st, assistant(1, 'a', [{ type: 'tool_use', id: 't', name: 'Read', input: { file_path: '/a/b.txt' } }]));
  applyEntry(st, user(2, 'reminder', { isMeta: true }));
  assert.equal(summarize(st).tool.label, 'b.txt');
  applyEntry(st, user(3, '[Request interrupted by user for tool use]'));
  assert.equal(summarize(st).interruptedAt, T0 + 3 * 60e3);
  assert.equal(summarize(st).tool.state, 'done'); // the open call was dropped
  applyEntry(st, assistant(4, 'b', 'not a list'));
  assert.equal(summarize(st).interruptedAt, 0);
  // a subagent line inside the main file counts for the tokens, not for the session's state
  applyEntry(st, assistant(5, 'side', [{ type: 'text', text: 'Frage?' }], { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 99999 }, { isSidechain: true }));
  applyEntry(st, user(5, 'side prompt', { isSidechain: true }));
  assert.equal(summarize(st).asks, false);
  assert.equal(st.context, 1015);
  assert.equal(st.cwd, '/code/app');
});

test('usage: tokens per ten minutes, each API answer once, old buckets dropped, rewritten file re-read', async () => {
  const file = path.join(tmp, 'u.jsonl');
  let now = T0 + 3600e3;
  const tr = createTranscripts({ now: () => now });
  write(file, [
    assistant(0, 'm1', []), assistant(0, 'm1', []), // one answer, two lines: 35 tokens once
    assistant(3, 'm2', []),
    assistant(25, 'm3', [], { output_tokens: 7 }),
    { type: 'assistant', timestamp: at(30), message: { content: [] } }, // no usage
    assistant(31, undefined, []), // no id
  ]);
  const u = await tr.usage(file);
  assert.equal(u.cwd, '/code/app');
  const b0 = Math.floor(T0 / BUCKET_MS) * BUCKET_MS;
  assert.deepEqual([...u.buckets], [[b0, 70], [b0 + 2 * BUCKET_MS, 7]]);

  now = T0 + 9 * 86400e3; // more than 8 days later the old buckets are gone
  assert.equal((await tr.usage(file)).buckets.size, 0);

  write(file, [assistant(0, 'n1', [])]); // shorter than before: the file was rewritten
  assert.equal((await tr.usage(file)).buckets.size, 0); // still older than 8 days
  tr.forget(file);
  assert.equal(tr.size, 0);
  assert.equal(await tr.usage(path.join(tmp, 'missing.jsonl')), null);
});

test('subagents: unfinished ones count as running, without a meta file those that wrote recently', async () => {
  const transcript = path.join(tmp, 'sess.jsonl');
  const dir = path.join(tmp, 'sess', 'subagents');
  const sub = createSubagents({ window: 60e3, stale: 900e3, now: () => T0 });
  assert.deepEqual(await sub(transcript), { list: [], activityAt: 0 });
  assert.deepEqual(await sub(undefined), { list: [], activityAt: 0 });

  fs.mkdirSync(dir, { recursive: true });
  const put = (id, ageMs, meta) => {
    fs.writeFileSync(path.join(dir, `agent-${id}.jsonl`), '');
    fs.utimesSync(path.join(dir, `agent-${id}.jsonl`), new Date(T0 - ageMs), new Date(T0 - ageMs));
    if (meta) fs.writeFileSync(path.join(dir, `agent-${id}.meta.json`), meta);
  };
  put('b', 10e3, JSON.stringify({ agentType: 'Explore', description: 'Find the parser', requestShape: 'background' }));
  put('a', 30e3); // no meta file: the recent write counts
  put('quiet', 600e3, '{}'); // silent for long, but not marked finished: a long tool call
  put('nometa-old', 600e3);
  put('through', 5e3, JSON.stringify({ agentType: 'Plan', finished: true }));
  put('killed', 1000e3, '{}'); // never marked, silent beyond `stale`
  put('broken', 5e3, '{not json'); // unreadable meta: the recent write counts
  fs.writeFileSync(path.join(dir, 'notes.txt'), '');
  const r = await sub(transcript);
  assert.deepEqual(r.list, [
    { id: 'a', type: '', description: '', background: false },
    { id: 'b', type: 'Explore', description: 'Find the parser', background: true },
    { id: 'broken', type: '', description: '', background: false },
    { id: 'quiet', type: '', description: '', background: false },
  ]);
  assert.equal(r.activityAt, T0 - 5e3);
  assert.equal((await sub(transcript)).list.length, 4); // meta comes from the cache
  // the agent is through: its meta file is rewritten and it leaves the list
  fs.writeFileSync(path.join(dir, 'agent-b.meta.json'), JSON.stringify({ agentType: 'Explore', finished: true }));
  fs.utimesSync(path.join(dir, 'agent-b.meta.json'), new Date(T0 + 5e3), new Date(T0 + 5e3));
  assert.deepEqual((await sub(transcript)).list.map((a) => a.id), ['a', 'broken', 'quiet']);
  assert.equal(typeof createSubagents(), 'function');
  assert.equal(createTranscripts().size, 0);
});
