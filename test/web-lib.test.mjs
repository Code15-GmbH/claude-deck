import assert from 'node:assert/strict';
import { test } from 'vitest';
import { activity, contextOf, gitBadges, helpers, stalled, SUB_MAX, subLabel, timeline, tokens, urgency } from '../web/src/lib.js';
import { displayState } from '../server/store.mjs';
import { ago, board, needsYou, network, profileOf, projectOf, span, stateOf, STATUS_LABEL, when, where, zoomAt } from '../web/src/lib.js';
import { board as serverBoard } from '../server/store.mjs';

test('profileOf knows the named profiles and falls back for others', () => {
  assert.deepEqual(profileOf('code15-belege'), { label: 'Belege', color: 'var(--p-belege)' });
  assert.deepEqual(profileOf('kunde'), { label: 'kunde', color: 'var(--p-other)' });
});

test('ago in German', () => {
  assert.equal(ago(10e3), 'gerade eben');
  assert.equal(ago(5 * 60e3), 'vor 5 min');
  assert.equal(ago(120 * 60e3), 'vor 2 h');
  assert.equal(ago(135 * 60e3), 'vor 2 h 15 min');
  assert.equal(ago(50 * 3600e3), 'vor 2 T');
});

test('span', () => {
  assert.equal(span(200), '1 s');
  assert.equal(span(42e3), '42 s');
  assert.equal(span(7 * 60e3), '7 min');
  assert.equal(span(125 * 60e3), '2 h 5 min');
});

test('board matches the server order and caps the quiet row at 12', () => {
  const sessions = [
    { id: 'd1', status: 'done', attentionAt: 1, updatedAt: 1 },
    { id: 'd2', status: 'waiting', attentionAt: 5, updatedAt: 5 },
    { id: 'acked', status: 'done', attentionAt: 9, ackedAt: 20, updatedAt: 9 },
    { id: 'w', status: 'working', turnStartedAt: 3, updatedAt: 3 },
    { id: 'w0', status: 'working', updatedAt: 3 },
    ...Array.from({ length: 14 }, (_, i) => ({ id: `i${i}`, status: 'idle', updatedAt: i })),
  ];
  const b = board(sessions);
  assert.deepEqual(b.attention.map((s) => s.id), ['d2', 'd1']);
  assert.deepEqual(b.working.map((s) => s.id), ['w', 'w0']);
  assert.equal(b.quiet.length, 12);
  assert.equal(b.quiet[0].id, 'acked');
  const server = serverBoard(Object.fromEntries(sessions.map((s) => [s.id, s])));
  assert.deepEqual(b.attention.map((s) => s.id), server.attention.map((s) => s.id));
  assert.deepEqual(b.quiet.map((s) => s.id), server.quiet.slice(0, 12).map((s) => s.id));
  assert.equal(needsYou({ status: 'waiting' }), true);
});

test('where describes the terminal location', () => {
  assert.equal(where({}), '?');
  assert.equal(where({ location: { app: 'iTerm', gone: true, desktop: 'D1' } }), 'iTerm · Tab geschlossen');
  assert.equal(where({ location: { app: 'iTerm', desktop: 'Desktop 5', tab: 2, tty: 'ttys1' } }), 'iTerm · Desktop 5 · Tab 2');
  assert.equal(where({ location: { app: 'Cursor', tty: 'ttys1' } }), 'Cursor · ttys1');
});

test('when describes how long a session has been in its status', () => {
  const now = 100 * 60e3;
  assert.equal(when({ status: 'done', attentionAt: now - 5 * 60e3 }, now), 'fertig vor 5 min');
  assert.equal(when({ status: 'done' }, now), 'fertig gerade eben');
  assert.equal(when({ status: 'waiting', attentionAt: now - 5 * 60e3 }, now), 'wartet seit 5 min');
  assert.equal(when({ status: 'working', turnStartedAt: now - 7 * 60e3 }, now), 'läuft seit 7 min');
  assert.equal(when({ status: 'working', updatedAt: now - 2 * 60e3 }, now), 'läuft seit 2 min');
  assert.equal(when({ status: 'ended', endedAt: now - 60 * 60e3 }, now), 'beendet vor 1 h');
  assert.equal(when({ status: 'ended', updatedAt: now - 3 * 60e3 }, now), 'beendet vor 3 min');
  assert.equal(when({ status: 'idle', startedAt: now - 9 * 60e3 }, now), 'offen seit 9 min');
  assert.equal(STATUS_LABEL.working, 'IN ARBEIT');
});

test('projectOf prefers the repository, then the worktree parent, then the folder', () => {
  assert.equal(projectOf({ repo: 'kanzki', project: 'provisioning' }), 'kanzki');
  assert.equal(projectOf({ cwd: '/p/kanzki/.claude/worktrees/postfach', project: 'postfach' }), 'kanzki');
  assert.equal(projectOf({ cwd: '/p/dinnito', project: 'dinnito' }), 'dinnito');
  assert.equal(projectOf({}), '?');
});

test('stateOf: a checked-off finished session is idle, everything else keeps its status', () => {
  assert.equal(stateOf({ status: 'done', ackedAt: 5 }), 'idle');
  assert.equal(stateOf({ status: 'done' }), 'done');
  assert.equal(stateOf({ status: 'waiting', ackedAt: 5 }), 'waiting');
});

test('network hangs sessions on their project around the hub', () => {
  const sessions = [
    { id: 'b', status: 'working', repo: 'beta', startedAt: 2 },
    { id: 'a2', status: 'done', repo: 'alpha', startedAt: 9 },
    { id: 'a1', status: 'waiting', repo: 'alpha', startedAt: 1 },
    { id: 'a0', status: 'idle', repo: 'alpha' },
    { id: 'a00', status: 'idle', repo: 'alpha' },
    { id: 'gone', status: 'ended', repo: 'gamma' },
  ];
  const net = network(sessions, { width: 1000, height: 600 });
  assert.deepEqual(net.hub, { x: 500, y: 300 });
  assert.deepEqual(net.projects.map((p) => [p.name, p.count, p.working, p.state]), [['alpha', 4, 0, 'waiting'], ['beta', 1, 1, 'working']]);
  assert.deepEqual(net.agents.map((a) => a.id), ['a0', 'a00', 'a1', 'a2', 'b']);
  assert.deepEqual(net.agents.map((a) => a.project), ['alpha', 'alpha', 'alpha', 'alpha', 'beta']);
  // clockwise from the top: labels beside the dot on the sides, below it at the bottom
  assert.deepEqual(net.agents.map((a) => a.side), ['right', 'right', 'bottom', 'bottom', 'left']);
  for (const a of net.agents) {
    // all on the outer ellipse (rx 282, ry 226), projects well inside it
    const d = ((a.x - 500) / 282) ** 2 + ((a.y - 300) / 226.4) ** 2;
    assert.ok(Math.abs(d - 1) < 0.02, `${a.id} at ${a.x},${a.y}`);
  }
  for (const p of net.projects) assert.ok(((p.x - 500) / 282) ** 2 + ((p.y - 300) / 226.4) ** 2 < 0.3);
  // the project sits in the middle of its sector: with one session, hub, project and session are in line
  const beta = net.projects[1], b = net.agents[4];
  assert.ok(Math.abs(Math.atan2(beta.y - 300, beta.x - 500) - Math.atan2(b.y - 300, b.x - 500)) < 0.2);
});

test('network: crowded rings alternate between two radii, tiny stages keep a minimum, empty is fine', () => {
  const many = Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, status: 'idle', project: 'p', startedAt: i }));
  const net = network(many, { width: 1000, height: 600, em: 10 });
  const radius = (a) => Math.round(Math.hypot((a.x - 500) / 352, (a.y - 300) / 254) * 100) / 100;
  assert.deepEqual(net.agents.slice(0, 4).map(radius), [1, 0.74, 1, 0.74]);
  // inner ring: label above or below, never beside the dot
  assert.deepEqual(net.agents.map((a) => a.side), ['top', 'top', 'right', 'bottom', 'bottom', 'bottom', 'left', 'bottom', 'left', 'top']);

  const tiny = network(many.slice(0, 1), { width: 200, height: 100 });
  assert.deepEqual([tiny.agents[0].x, tiny.agents[0].y], [100, 72]); // rx 40, ry 22: straight below the hub

  // two projects side by side at the top: the second name would sit on the first, so it moves a ring further out
  const pair = network([{ id: 'x', status: 'idle', project: 'western-romantik' }, { id: 'y', status: 'idle', project: 'zebra-crossing' },
    ...many.map((s) => ({ ...s, project: 'aaa' }))], { width: 1000, height: 600, em: 24 });
  const [, west, zebra] = pair.projects;
  const ring = (p) => Math.round(Math.hypot((p.x - 500) / 200, (p.y - 300) / 189.6) * 100) / 100;
  assert.deepEqual([ring(west), ring(zebra)], [0.42, 0.56]);

  assert.deepEqual(network([], { width: 10, height: 10 }), { hub: { x: 5, y: 5 }, projects: [], agents: [] });
});

test('zoomAt keeps the point under the cursor in place and stays within its limits', () => {
  const v = zoomAt({ k: 1, x: 0, y: 0 }, { x: 100, y: 50 }, 2);
  assert.deepEqual(v, { k: 2, x: -100, y: -50 }); // world point 100,50 is still at 100,50 on screen
  assert.deepEqual(zoomAt(v, { x: 100, y: 50 }, 0.5), { k: 1, x: 0, y: 0 });
  assert.equal(zoomAt({ k: 3, x: 0, y: 0 }, { x: 0, y: 0 }, 5).k, 4);
  assert.equal(zoomAt({ k: 1, x: 7, y: 7 }, { x: 0, y: 0 }, 0.01).k, 0.4);
  assert.deepEqual(zoomAt({ k: 4, x: 10, y: 20 }, { x: 300, y: 300 }, 2), { k: 4, x: 10, y: 20 }); // at the limit nothing moves
});

test('asks: a finished turn with a question, same rule as the server', () => {
  for (const s of [{ status: 'done', asks: true }, { status: 'done', asks: true, ackedAt: 1 }, { status: 'done' }, { status: 'working', asks: true }, { status: 'waiting' }]) {
    assert.equal(stateOf(s), displayState(s));
  }
  assert.equal(stateOf({ status: 'done', asks: true }), 'asks');
  assert.equal(STATUS_LABEL.asks, 'FRAGE');
  const now = 100 * 60e3;
  assert.equal(when({ status: 'done', asks: true, attentionAt: now - 5 * 60e3 }, now), 'fragt seit 5 min');
  assert.equal(when({ status: 'done', asks: true, ackedAt: 1, attentionAt: now - 5 * 60e3 }, now), 'fertig vor 5 min');
  // the most urgent state names the project
  const net = network([{ id: 'a', status: 'done', asks: true, project: 'p' }, { id: 'b', status: 'working', project: 'p' }], { width: 800, height: 600 });
  assert.equal(net.projects[0].state, 'asks');
});

test('stalled: working but silent for more than ten minutes', () => {
  const now = 100 * 60e3;
  assert.equal(stalled({ status: 'working', activityAt: now - 11 * 60e3 }, now), true);
  assert.equal(stalled({ status: 'working', activityAt: now - 9 * 60e3 }, now), false);
  assert.equal(stalled({ status: 'working' }, now), false); // no transcript read yet
  assert.equal(stalled({ status: 'done', activityAt: 1 }, now), false);
  assert.equal(when({ status: 'working', activityAt: now - 12 * 60e3, turnStartedAt: 0 }, now), 'still seit 12 min');
});

test('urgency grows with the time a permission or question waits', () => {
  const now = 100 * 60e3;
  const waits = (min, over = {}) => urgency({ status: 'waiting', attentionAt: now - min * 60e3, ...over }, now);
  assert.deepEqual([1, 3, 11, 31].map((m) => waits(m)), [0, 1, 2, 3]);
  assert.equal(waits(31, { status: 'done', asks: true }), 3);
  assert.equal(waits(31, { status: 'done' }), 0); // finished without a question does not nag
  assert.equal(waits(31, { ackedAt: 5 }), 0);
  assert.equal(urgency({ status: 'waiting' }, now), 0);
});

test('activity names the tool a session is on', () => {
  const on = (tool, status = 'working') => activity({ status, tool });
  assert.equal(on({ name: 'Bash', label: 'Run tests' }), 'Shell: Run tests');
  assert.equal(on({ name: 'Edit', label: 'store.mjs' }), 'bearbeitet store.mjs');
  assert.equal(on({ name: 'Agent', label: 'Review' }), 'Helfer: Review');
  assert.equal(on({ name: 'Bash', label: '' }), 'Shell');
  assert.equal(on({ name: 'mcp__claude-in-chrome__navigate', label: '' }), 'claude-in-chrome navigate');
  assert.equal(on({ name: 'TodoWrite', label: 'x' }), 'TodoWrite: x');
  assert.equal(on({ name: 'Bash', label: 'rm' }, 'waiting'), 'Shell: rm');
  assert.equal(on({ name: 'Bash', label: 'x' }, 'done'), '');
  assert.equal(on(null), '');
});

test('tokens and contextOf', () => {
  assert.deepEqual([0, 999, 1500, 233203, 6905499].map(tokens), ['0', '999', '2k', '233k', '6,9 Mio']);
  assert.equal(tokens(undefined), '0');
  assert.equal(contextOf({}), null);
  assert.deepEqual(contextOf({ context: 150e3 }), { tokens: 150e3, window: 0, pct: null }); // window unknown
  assert.deepEqual(contextOf({ context: 250e3 }), { tokens: 250e3, window: 1e6, pct: 25 }); // more than 200k: must be 1M
  assert.deepEqual(contextOf({ context: 170e3, contextWindow: 200e3 }), { tokens: 170e3, window: 200e3, pct: 85 });
});

test('gitBadges', () => {
  assert.deepEqual(gitBadges({}), []);
  assert.deepEqual(gitBadges({ git: { dirty: 0, ahead: 0, pr: null } }), []);
  assert.deepEqual(gitBadges({ git: { dirty: 3, ahead: 2, pr: { number: 7, state: 'OPEN', checks: 'fail' } } }),
    [{ kind: 'dirty', text: '3 offen' }, { kind: 'ahead', text: '2 nicht gepusht' }, { kind: 'fail', text: 'PR #7 CI rot' }]);
  const pr = (p) => gitBadges({ git: { pr: { number: 1, ...p } } })[0];
  assert.deepEqual(pr({ state: 'OPEN', checks: '' }), { kind: 'open', text: 'PR #1 offen' });
  assert.deepEqual(pr({ state: 'DRAFT', checks: 'pending' }), { kind: 'pending', text: 'PR #1 Entwurf, CI läuft' });
  assert.deepEqual(pr({ state: 'OPEN', checks: 'pass' }), { kind: 'pass', text: 'PR #1 CI grün' });
  assert.deepEqual(pr({ state: 'MERGED', checks: 'pass' }), { kind: 'merged', text: 'PR #1 gemergt' });
  assert.deepEqual(pr({ state: 'CLOSED', checks: 'fail' }), { kind: 'closed', text: 'PR #1 geschlossen' });
});

test('timeline turns the history into rows of segments and totals', () => {
  const e = (t, id, state, over = {}) => ({ t, id, project: 'p', profile: 'main', title: '', state, ...over });
  const history = {
    from: 1000,
    before: [e(500, 'a', 'working', { title: 'Alt' }), e(600, 'gone', 'idle')],
    events: [
      e(2000, 'a', 'asks'), e(2500, 'a', 'working', { title: 'Neu' }), e(3000, 'a', 'idle'),
      e(2000, 'b', 'waiting', { project: 'a-first', profile: '' }), e(2000, 'b', 'done'), // same instant: no empty segment
      e(4000, 'c', 'idle', { project: '' }),
    ],
  };
  const day = timeline(history, 5000);
  assert.deepEqual(day.rows.map((r) => [r.project, r.id, r.title, r.profile]), [['a-first', 'b', '', 'main'], ['p', 'a', 'Neu', 'main']]);
  assert.deepEqual(day.rows[1].segments, [{ state: 'working', start: 1000, end: 2000 }, { state: 'asks', start: 2000, end: 2500 }, { state: 'working', start: 2500, end: 3000 }]);
  assert.deepEqual(day.rows[0].segments, [{ state: 'done', start: 2000, end: 5000 }]); // still open: runs until now
  assert.deepEqual(day.totals, { working: 1500, waiting: 0, asks: 500, done: 3000 });
  assert.equal(day.start, 1000);
  assert.deepEqual(timeline({ from: 0 }, 9), { rows: [], totals: { working: 0, waiting: 0, asks: 0, done: 0 }, start: 9 });
});

test('network places running subagents in a column beside the dot, away from the label', () => {
  const subagents = Array.from({ length: 8 }, (_, i) => ({ id: `h${i}`, type: 'Explore', description: `d${i}` }));
  const net = network([{ id: 'a', status: 'working', project: 'p', subagents }, { id: 'b', status: 'idle', project: 'q' }], { width: 1000, height: 600 });
  const [a, b] = net.agents;
  assert.equal(a.subs.length, SUB_MAX);
  assert.deepEqual(b.subs, []);
  assert.equal(a.side, 'right');
  for (const sub of a.subs) {
    assert.ok(sub.x < a.x, 'on the left of a dot whose label is on the right');
    assert.equal(sub.label, 'left');
  }
  assert.equal(new Set(a.subs.map((s) => s.y)).size, SUB_MAX); // one below the other
  assert.equal(a.subs[0].type, 'Explore');
  assert.deepEqual(a.subs.map((s) => s.more), [0, 0, 0, 0, 0, 2]); // the last one stands for the rest

  // a label above or below the dot: the column leaves on the other side
  const many = Array.from({ length: 4 }, (_, i) => ({ id: `s${i}`, status: 'idle', project: 'p', startedAt: i, subagents: [{ id: 'x' }, { id: 'y' }] }));
  const sides = network(many, { width: 1000, height: 600 }).agents;
  for (const g of sides) {
    if (g.side === 'top') assert.ok(g.subs.every((s) => s.y > g.y && s.x === g.x));
    if (g.side === 'bottom') assert.ok(g.subs.every((s) => s.y < g.y && s.x === g.x));
    if (g.side === 'left') assert.ok(g.subs.every((s) => s.x > g.x && s.label === 'right'));
  }
  assert.ok(new Set(sides.map((g) => g.side)).size > 1);
});

test('a session waiting for its helpers says so', () => {
  const s = { status: 'working', background: true, finishedAt: 1000, tool: { name: 'Agent', label: 'x' }, subagents: [{ id: 'a' }, { id: 'b' }] };
  assert.equal(activity(s), 'wartet auf 2 Helfer');
  assert.equal(activity({ ...s, subagents: [] }), 'wartet auf Helfer');
  assert.equal(helpers({}), 'wartet auf Helfer');
  assert.equal(when(s, 1000 + 120e3), 'wartet auf Helfer seit 2 min');
  assert.equal(stateOf(s), 'working');
  assert.equal(subLabel({ type: 'Explore', description: 'Find it' }), 'Find it');
  assert.equal(subLabel({ type: 'Explore', description: 'Find it' }, true), 'Explore');
  assert.equal(subLabel({}), 'Helfer');
});
