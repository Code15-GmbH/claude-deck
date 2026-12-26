import assert from 'node:assert/strict';
import { test } from 'vitest';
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
    // all on the outer ellipse (rx 282, ry 236), projects well inside it
    const d = ((a.x - 500) / 282) ** 2 + ((a.y - 300) / 236) ** 2;
    assert.ok(Math.abs(d - 1) < 0.02, `${a.id} at ${a.x},${a.y}`);
  }
  for (const p of net.projects) assert.ok(((p.x - 500) / 282) ** 2 + ((p.y - 300) / 236) ** 2 < 0.3);
  // the project sits in the middle of its sector: with one session, hub, project and session are in line
  const beta = net.projects[1], b = net.agents[4];
  assert.ok(Math.abs(Math.atan2(beta.y - 300, beta.x - 500) - Math.atan2(b.y - 300, b.x - 500)) < 0.2);
});

test('network: crowded rings alternate between two radii, tiny stages keep a minimum, empty is fine', () => {
  const many = Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, status: 'idle', project: 'p', startedAt: i }));
  const net = network(many, { width: 1000, height: 600, em: 10 });
  const radius = (a) => Math.round(Math.hypot((a.x - 500) / 352, (a.y - 300) / 236) * 100) / 100;
  assert.deepEqual(net.agents.slice(0, 4).map(radius), [1, 0.74, 1, 0.74]);
  assert.equal(net.agents.some((a) => a.side === 'bottom'), true);

  const tiny = network(many.slice(0, 1), { width: 200, height: 100 });
  assert.deepEqual([tiny.agents[0].x, tiny.agents[0].y], [100, 72]); // rx 40, ry 22: straight below the hub

  // two projects side by side at the top: the second name would sit on the first, so it moves a ring further out
  const pair = network([{ id: 'x', status: 'idle', project: 'western-romantik' }, { id: 'y', status: 'idle', project: 'zebra-crossing' },
    ...many.map((s) => ({ ...s, project: 'aaa' }))], { width: 1000, height: 600, em: 24 });
  const [, west, zebra] = pair.projects;
  const ring = (p) => Math.round(Math.hypot((p.x - 500) / 200, (p.y - 300) / 236) * 100) / 100;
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
