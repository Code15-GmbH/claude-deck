import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { createHistory } from '../server/history.mjs';

let tmp, file;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-history-')); file = path.join(tmp, 'history.jsonl'); });
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));
const DAY = 86400e3;
const s = (id, over = {}) => ({ id, project: 'folder', repo: 'repo', profile: 'main', title: 'T', ...over });

test('record writes only changes, since() gives the day and what was before it', () => {
  let now = 100 * DAY;
  const h = createHistory({ file, now: () => now });
  assert.equal(h.record(s('new'), 'ended'), false); // a session first seen ended is no story
  assert.equal(h.record(s('a'), 'working'), true);
  assert.equal(h.record(s('a'), 'working'), false);
  now += 60e3;
  assert.equal(h.record(s('a'), 'done'), true);
  h.record(s('b', { repo: '', title: '' }), 'waiting');
  now += 60e3;
  h.record(s('b'), 'ended');

  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines[0], { t: 100 * DAY, id: 'a', project: 'repo', profile: 'main', title: 'T', state: 'working' });
  assert.equal(lines[2].project, 'folder');
  assert.equal(lines.length, 4);

  const day = h.since(100 * DAY + 30e3);
  assert.deepEqual(day.before.map((e) => [e.id, e.state]), [['a', 'working']]);
  assert.deepEqual(day.events.map((e) => [e.id, e.state]), [['a', 'done'], ['b', 'waiting'], ['b', 'ended']]);
  assert.equal(day.now, now);
  assert.deepEqual(h.since(now + 1).before.map((e) => e.id), ['a']); // b ended before: nothing to carry over
});

test('a restart continues from the file and drops what is older than 14 days', () => {
  fs.writeFileSync(file, [
    JSON.stringify({ t: 80 * DAY, id: 'old', project: 'p', profile: 'main', title: '', state: 'working' }),
    'broken line',
    JSON.stringify({ t: 99 * DAY, id: 'a', project: 'p', profile: 'main', title: '', state: 'working' }),
  ].join('\n') + '\n');
  const h = createHistory({ file, now: () => 100 * DAY });
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 1); // rewritten without the old and the broken line
  assert.equal(h.record(s('a'), 'working'), false); // known from the file
  assert.deepEqual(h.since(0).events.map((e) => e.id), ['a']);
});

test('a file that cannot be written is logged, not thrown', () => {
  const log = { error: vi.fn() };
  const h = createHistory({ file: path.join(tmp, 'missing-dir', 'h.jsonl'), log });
  assert.equal(h.record(s('a'), 'working'), true);
  assert.match(log.error.mock.calls[0][0], /history failed/);
  assert.equal(h.since(0).events.length, 1); // still kept in memory
  assert.equal(typeof createHistory({ file }).since(0).now, 'number');
});
