import assert from 'node:assert/strict';
import { test } from 'vitest';
import { EXTRA_VIEWS, nextWall, requestedWall, WALL_VIEWS } from '../server/wall.mjs';
import { lastQuestion } from '../server/transcript.mjs';
import { CLEAR_MS, network, shortSpan, usageBars, wall, WALL_LABEL, wallLayout, wallSessions, warnings } from '../web/src/lib.js';

const MIN = 60e3;
const NOW = 1000 * MIN;

test('the wall key walks through the views and wraps around', () => {
  assert.deepEqual(WALL_VIEWS, ['auto', 'liste', 'netz', 'tag']);
  assert.deepEqual(WALL_VIEWS.map(nextWall), ['liste', 'netz', 'tag', 'auto']);
  assert.equal(nextWall('unknown'), 'auto');
  assert.deepEqual(Object.keys(WALL_LABEL), [...WALL_VIEWS, ...EXTRA_VIEWS]); // the dashboard names every view the server knows
  assert.equal(nextWall('kameras'), 'auto'); // the camera view is not part of the round
});

test('the camera view is toggled by its own key', () => {
  assert.equal(requestedWall('netz', { toggle: 'kameras' }), 'kameras');
  assert.equal(requestedWall('kameras', { toggle: 'kameras' }), 'auto');
  assert.equal(requestedWall('auto', { view: 'kameras' }), 'kameras');
  assert.equal(requestedWall('kameras', { next: true }), 'auto');
  assert.equal(requestedWall('auto', { toggle: 'nonsense' }), '');
  assert.equal(wallLayout('kameras', { answers: [1] }), 'kameras');
});

test('requestedWall takes a known view or the next one', () => {
  assert.equal(requestedWall('auto', { next: true }), 'liste');
  assert.equal(requestedWall('auto', { view: 'tag' }), 'tag');
  assert.equal(requestedWall('auto', { view: 'board' }), '');
  assert.equal(requestedWall('auto', null), '');
});

test('lastQuestion is the last line of an answer that ends with a question, without Markdown', () => {
  assert.equal(lastQuestion('Fertig.\n\n**Soll ich die alte Route entfernen?**'), 'Soll ich die alte Route entfernen?');
  assert.equal(lastQuestion('- Passt `das` so?'), 'Passt das so?');
  assert.equal(lastQuestion('Alles erledigt.'), '');
  assert.equal(lastQuestion(''), '');
  assert.equal(lastQuestion(`${'x'.repeat(300)}?`).length, 240);
});

test('wallSessions checks a finished turn off after the clear time, unless it asks', () => {
  const sessions = [
    { id: 'old', status: 'done', attentionAt: NOW - 31 * MIN },
    { id: 'fresh', status: 'done', attentionAt: NOW - 5 * MIN },
    { id: 'asks', status: 'done', asks: true, attentionAt: NOW - 90 * MIN },
    { id: 'acked', status: 'done', attentionAt: NOW - 90 * MIN, ackedAt: 5 },
    { id: 'waits', status: 'waiting', attentionAt: NOW - 90 * MIN },
    { id: 'noTime', status: 'done' },
  ];
  const out = wallSessions(sessions, NOW);
  assert.equal(out[0].ackedAt, NOW - 31 * MIN + CLEAR_MS);
  assert.equal(out[0].cleared, true);
  assert.equal(sessions[0].ackedAt, undefined); // the session itself stays as it is
  assert.deepEqual(out.slice(1), sessions.slice(1));
  assert.equal(wallSessions(sessions, NOW, 0), sessions); // 0: never
  assert.equal(wallSessions(sessions, NOW, 120 * MIN)[0].ackedAt, undefined);
});

test('wall sorts each list by key number and says how loud it is', () => {
  const sessions = [
    { id: 'idle-old', status: 'idle', updatedAt: 1 },
    { id: 'q', status: 'done', asks: true, attentionAt: NOW - 36 * MIN },
    { id: 'work2', status: 'working' },
    { id: 'perm', status: 'waiting', attentionAt: NOW - 4 * MIN },
    { id: 'done', status: 'done', attentionAt: NOW - 9 * MIN },
    { id: 'work1', status: 'working' },
    { id: 'gone', status: 'ended' },
    { id: 'idle-new', status: 'done', ackedAt: 50, updatedAt: 2 },
    { id: 'unnumbered', status: 'working' },
  ];
  const m = wall(sessions, ['perm', 'work1', 'work2', 'q', 'done', 'idle-new', 'idle-old'], NOW);
  assert.deepEqual(m.answers.map((s) => s.id), ['perm', 'q']); // permissions before questions
  assert.deepEqual(m.working.map((s) => s.id), ['work1', 'work2', 'unnumbered']);
  assert.deepEqual(m.done.map((s) => s.id), ['done']);
  assert.deepEqual(m.quiet.map((s) => s.id), ['idle-new', 'idle-old']); // by key number, like every list
  assert.equal(m.num.get('q'), 4);
  assert.equal(m.num.get('unnumbered'), undefined);
  assert.deepEqual([m.permissions, m.questions, m.level], [1, 1, 'waiting']);
  assert.equal(m.oldest, 36 * MIN);
  assert.equal(m.lastDone, NOW - 9 * MIN);

  const asking = wall([{ id: 'q', status: 'done', asks: true }], undefined, NOW);
  assert.deepEqual([asking.level, asking.oldest, asking.num.size], ['asks', 0, 0]);
  const calm = wall([{ id: 'i', status: 'idle' }], [], NOW);
  assert.deepEqual([calm.level, calm.oldest, calm.lastDone], ['calm', 0, 0]);
  assert.deepEqual(calm.quiet.map((s) => s.id), ['i']);
});

test('wallLayout: automatic shows the list while an answer is open, the net otherwise', () => {
  assert.equal(wallLayout('auto', { answers: [{}] }), 'liste');
  assert.equal(wallLayout('auto', { answers: [] }), 'netz');
  assert.equal(wallLayout('tag', { answers: [{}] }), 'tag');
  assert.equal(wallLayout('liste', { answers: [] }), 'liste');
  assert.equal(wallLayout('nonsense', { answers: [] }), 'netz');
});

test('warnings: red checks first, then running checks, full context and stalled sessions', () => {
  const sessions = [
    { id: 'a', status: 'working', project: 'figoca', activityAt: NOW - 12 * MIN, git: { pr: { number: 7, state: 'OPEN', checks: 'pending' } } },
    { id: 'b', status: 'idle', repo: 'kanzki', context: 180e3, contextWindow: 200e3, git: { pr: { number: 9, state: 'OPEN', checks: 'fail' } } },
    { id: 'c', status: 'idle', project: 'planni', context: 170e3, contextWindow: 200e3, git: { pr: { number: 3, state: 'MERGED', checks: 'fail' } } },
    { id: 'c2', status: 'idle', project: 'planni', context: 170e3, contextWindow: 200e3, git: { pr: { number: 4, state: 'CLOSED', checks: 'fail' } } },
    { id: 'd', status: 'idle', project: 'ok', context: 10e3, contextWindow: 200e3, git: { pr: { number: 5, state: 'OPEN', checks: 'pass' } } },
    { id: 'e', status: 'ended', project: 'weg', context: 199e3, contextWindow: 200e3 },
    { id: 'f', status: 'idle', project: 'leer' },
  ];
  assert.deepEqual(warnings(sessions, NOW), [
    { kind: 'fail', text: 'CI rot · kanzki PR #9' },
    { kind: 'fail', text: 'Kontext 90 % · kanzki' },
    { kind: 'pending', text: 'CI läuft · figoca PR #7' },
    { kind: 'pending', text: 'still seit 12 min · figoca' },
    { kind: 'pending', text: 'Kontext 85 % · planni' }, // two sessions of one project, said once
  ]);
});

test('usageBars: profiles with tokens in the last five hours, relative to the busiest', () => {
  assert.deepEqual(usageBars(undefined), []);
  const bars = usageBars({ profiles: { main: { h5: 500e3 }, planni: { h5: 2e6 }, kunde: { h5: 1e3 }, still: { h5: 0, day: 9 } } });
  assert.deepEqual(bars.map((b) => [b.name, b.label, b.text, b.pct]), [['main', 'Normal', '500k', 25], ['planni', 'planni', '2,0 Mio', 100], ['kunde', 'kunde', '1k', 2]]);
  assert.equal(bars[1].color, 'var(--p-planni)');
});

test('shortSpan', () => {
  assert.equal(shortSpan(-5), '0 min');
  assert.equal(shortSpan(12.9 * MIN), '12 min');
  assert.equal(shortSpan(65 * MIN), '1 h 05');
});

test('network leaves more room beside the dots for the wall labels', () => {
  const sessions = [{ id: 'a', status: 'idle', project: 'p', startedAt: 1 }];
  const narrow = network(sessions, { width: 1800, height: 700, em: 20 });
  const wide = network(sessions, { width: 1800, height: 700, em: 20, labelEm: 17.5 });
  assert.ok(Math.abs(wide.agents[0].x - 900) <= Math.abs(narrow.agents[0].x - 900));
  const top = network([...sessions, { id: 'b', status: 'idle', project: 'q', startedAt: 1 }, { id: 'c', status: 'idle', project: 'r', startedAt: 1 }, { id: 'd', status: 'idle', project: 's', startedAt: 1 }], { width: 1800, height: 700, em: 20, labelEm: 17.5 });
  const flank = top.agents.find((a) => a.side === 'right');
  assert.equal(flank.x - 900, Math.round(Math.cos(Math.atan2((flank.y - 350) / (350 - 92), (flank.x - 900) / (900 - 350 - 28))) * (900 - 350 - 28)));
});
