import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { alive, answerBlock, createDeck, makeGitBranch, makeGitRepo, MIME, readBody, safeEqual, urls, viewKey } from '../server/server.mjs';

const cfg = { ingestToken: 'in-token', viewToken: 'view-token' };
let tmp, deck, base;
const quietLog = () => ({ error: vi.fn() });
const fakeLocate = () => vi.fn(async (list) => ({ locations: new Map(list.map((s) => [s.id, { app: 'iTerm', tab: 1 }])), currentDesktop: ['Desktop 1'] }));

async function start(opts = {}) {
  deck = createDeck({
    cfg,
    statePath: path.join(tmp, 'state.json'),
    dir: tmp,
    dist: path.join(tmp, 'dist'),
    locate: fakeLocate(),
    focus: vi.fn(async () => ({ ok: true, reason: 'iterm' })),
    gitBranch: vi.fn(async () => 'main'),
    gitRepo: vi.fn(async () => 'proj'),
    gitState: vi.fn(async () => null),
    transcripts: { read: vi.fn(async () => null), usage: vi.fn(async () => null) },
    subagentsOf: vi.fn(async () => ({ list: [], activityAt: 0 })),
    roots: [],
    historyPath: path.join(tmp, 'history.jsonl'),
    answer: vi.fn(async (s, what) => ({ ok: true, reason: what })),
    isAlive: () => true,
    saveDelay: 0,
    refreshDelay: 0,
    log: quietLog(),
    ...opts,
  });
  await new Promise((r) => deck.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${deck.server.address().port}`;
  return deck;
}
const post = (p, body, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const event = (body) => post('/api/event', body, { Authorization: 'Bearer in-token' });
const ev = (evName, extra = {}) => ({ event: evName, sessionId: 's1', cwd: '/p/proj', ts: Date.now(), ...extra });
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-server-')); });
afterEach(async () => { if (deck) await deck.close(); deck = null; fs.rmSync(tmp, { recursive: true, force: true }); vi.useRealTimers(); });

test('safeEqual and viewKey', () => {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
  assert.equal(safeEqual(undefined, ''), true);
  const url = new URL('http://x/?key=q');
  assert.equal(viewKey({ headers: {} }, url), 'q');
  assert.equal(viewKey({ headers: { authorization: 'bearer h' } }, new URL('http://x/')), 'h');
  assert.equal(viewKey({ headers: {} }, new URL('http://x/')), '');
  assert.equal(MIME['.js'], 'text/javascript');
});

test('urls lists localhost, the Bonjour name and LAN addresses', () => {
  const list = urls({ viewToken: 'k' }, 4777, { exec: () => Buffer.from('MyMac\n'), lan: () => ['10.0.0.2'] });
  assert.deepEqual(list, ['http://localhost:4777/?key=k', 'http://MyMac.local:4777/?key=k', 'http://10.0.0.2:4777/?key=k']);
  const fallback = urls({ viewToken: 'k' }, 1, { exec: () => { throw new Error('no scutil'); }, lan: () => [] });
  assert.equal(fallback[1], `http://${os.hostname().split('.')[0]}.local:1/?key=k`);
  assert.equal(urls({ viewToken: 'k' }, 1).length >= 2, true); // real defaults do not throw
});

test('makeGitBranch caches per folder', async () => {
  const exec = vi.fn((cmd, args, opts, cb) => cb(null, 'feature/x\n'));
  const branch = makeGitBranch({ exec });
  assert.equal(await branch('/a'), 'feature/x');
  assert.equal(await branch('/a'), 'feature/x');
  assert.equal(exec.mock.calls.length, 1);
  assert.deepEqual(exec.mock.calls[0][1], ['-C', '/a', 'branch', '--show-current']);
  const failing = makeGitBranch({ exec: (cmd, args, opts, cb) => cb(new Error('not a repo')), ttl: -1 });
  assert.equal(await failing('/b'), '');
  assert.equal(typeof makeGitBranch(), 'function');
});

test('makeGitRepo names the main checkout, also for worktrees and subfolders', async () => {
  const exec = vi.fn((cmd, args, opts, cb) => cb(null, '/code/kanzki/.git\n'));
  const repo = makeGitRepo({ exec });
  assert.equal(await repo('/code/kanzki/.claude/worktrees/x'), 'kanzki');
  assert.deepEqual(exec.mock.calls[0][1], ['-C', '/code/kanzki/.claude/worktrees/x', 'rev-parse', '--path-format=absolute', '--git-common-dir']);
  const odd = makeGitRepo({ exec: (cmd, args, opts, cb) => cb(null, '/code/app/.git/modules/sub\n') });
  assert.equal(await odd('/code/app/sub'), '');
  const failing = makeGitRepo({ exec: (cmd, args, opts, cb) => cb(new Error('not a repo')) });
  assert.equal(await failing('/tmp'), '');
  assert.equal(typeof makeGitRepo(), 'function');
});

test('alive: running, missing and foreign processes', () => {
  assert.equal(alive(process.pid), true);
  vi.spyOn(process, 'kill').mockImplementationOnce(() => { throw Object.assign(new Error('x'), { code: 'ESRCH' }); });
  assert.equal(alive(123), false);
  vi.spyOn(process, 'kill').mockImplementationOnce(() => { throw Object.assign(new Error('x'), { code: 'EPERM' }); });
  assert.equal(alive(1), true);
});

test('readBody collects the body and rejects oversized ones', async () => {
  const req = new EventEmitter();
  const p = readBody(req);
  req.emit('data', Buffer.from('{"a"'));
  req.emit('data', Buffer.from(':1}'));
  req.emit('end');
  assert.equal(await p, '{"a":1}');
  const big = Object.assign(new EventEmitter(), { destroy: vi.fn() });
  const q = readBody(big, 4);
  big.emit('data', Buffer.from('12345'));
  await assert.rejects(q, /too large/);
  assert.equal(big.destroy.mock.calls.length, 1);
  const broken = new EventEmitter();
  const r = readBody(broken);
  broken.emit('error', new Error('reset'));
  await assert.rejects(r, /reset/);
});

test('health needs no key', async () => {
  await start();
  const res = await fetch(base + '/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('events need the ingest token and update the state', async () => {
  await start();
  assert.equal((await post('/api/event', ev('SessionStart'))).status, 401);
  assert.equal((await post('/api/event', ev('SessionStart'), { Authorization: 'Bearer view-token' })).status, 401);
  assert.equal((await event(ev('UserPromptSubmit', { prompt: 'Bau das', pid: 77 }))).status, 204);
  assert.equal((await event(ev('Notification', { notificationType: 'idle_prompt' }))).status, 204); // ignored
  assert.equal((await event('{broken')).status, 400);

  assert.equal((await fetch(base + '/api/state')).status, 401);
  assert.equal((await fetch(base + '/api/state?key=in-token')).status, 401);
  const res = await fetch(base + '/api/state?key=view-token');
  const st = await res.json();
  assert.ok(st.version >= 1);
  assert.equal(st.sessions[0].status, 'working');
  assert.equal(st.sessions[0].prompt, 'Bau das');
  const bearer = await fetch(base + '/api/state', { headers: { Authorization: 'Bearer view-token' } });
  assert.equal(bearer.status, 200);

  await tick(); // scheduled refresh: branch and location arrive
  const after = await (await fetch(base + '/api/state?key=view-token')).json();
  assert.equal(after.sessions[0].branch, 'main');
  assert.equal(after.sessions[0].repo, 'proj');
  assert.deepEqual(after.sessions[0].location, { app: 'iTerm', tab: 1 });
  assert.deepEqual(after.currentDesktop, ['Desktop 1']);
  // the state was saved to disk
  const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'state.json'), 'utf8'));
  assert.equal(saved.sessions.s1.status, 'working');
});

test('the stream sends the full state on connect and on every change', async () => {
  await start();
  const ctrl = new AbortController();
  const res = await fetch(base + '/api/stream?key=view-token', { signal: ctrl.signal });
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const first = dec.decode((await reader.read()).value);
  assert.match(first, /^retry: 3000\nevent: state\ndata: \{"version":0/);
  assert.equal(deck.clients.size, 1);
  await event(ev('Stop', { lastMessage: 'fertig' }));
  const second = dec.decode((await reader.read()).value);
  assert.match(second, /^event: state\ndata: .*"status":"done"/);
  ctrl.abort();
  await tick(50);
  assert.equal(deck.clients.size, 0);
});

test('ack clears and restores a finished session', async () => {
  await start();
  await event(ev('Stop'));
  assert.equal((await post('/api/ack', { id: 's1' })).status, 401);
  assert.equal((await post('/api/ack?key=view-token', { id: 's1' })).status, 204);
  assert.ok(deck.sessions.s1.ackedAt);
  await post('/api/ack?key=view-token', { id: 's1', acked: false });
  assert.equal(deck.sessions.s1.ackedAt, null);
  assert.equal((await post('/api/ack?key=view-token', { id: 'nope' })).status, 204);
  assert.equal((await post('/api/ack?key=view-token', 'x')).status, 400);
});

test('focus answers 200, 409 or 404', async () => {
  const focus = vi.fn().mockResolvedValueOnce({ ok: true, reason: 'iterm' }).mockResolvedValueOnce({ ok: false, reason: 'tab-closed' });
  await start({ focus });
  await event(ev('SessionStart'));
  const ok = await post('/api/focus?key=view-token', { id: 's1' });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true, reason: 'iterm' });
  assert.equal(focus.mock.calls[0][0].id, 's1');
  const closed = await post('/api/focus?key=view-token', { id: 's1' });
  assert.equal(closed.status, 409);
  assert.equal((await closed.json()).reason, 'tab-closed');
  const unknown = await post('/api/focus?key=view-token', { id: 'zzz' });
  assert.equal(unknown.status, 404);
  assert.equal((await fetch(base + '/api/nothing?key=view-token')).status, 404);
  assert.equal((await fetch(base + '/api/focus?key=view-token')).status, 404); // GET is not a focus
});

test('static dashboard files, SPA fallback and traversal protection', async () => {
  await start();
  assert.equal((await fetch(base + '/')).status, 503); // not built
  fs.mkdirSync(path.join(tmp, 'dist', 'assets'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'dist', 'index.html'), '<html>deck</html>');
  fs.writeFileSync(path.join(tmp, 'dist', 'assets', 'app.js'), 'console.log(1)');
  fs.writeFileSync(path.join(tmp, 'dist', 'assets', 'blob.xyz'), 'raw');
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'nope');
  const index = await fetch(base + '/');
  assert.equal(index.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(await index.text(), '<html>deck</html>');
  const js = await fetch(base + '/assets/app.js');
  assert.equal(js.headers.get('content-type'), 'text/javascript');
  assert.equal((await fetch(base + '/assets/blob.xyz')).headers.get('content-type'), 'application/octet-stream');
  assert.equal(await (await fetch(base + '/some/route')).text(), '<html>deck</html>');
  assert.equal(await (await fetch(base + '/assets')).text(), '<html>deck</html>'); // directory
  assert.equal(await (await fetch(base + '/%2e%2e/secret.txt')).text(), '<html>deck</html>');
});

test('state survives a restart; a broken state file starts empty', async () => {
  fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify({ sessions: { old: { id: 'old', status: 'idle', updatedAt: Date.now() } } }));
  await start();
  assert.deepEqual(Object.keys(deck.sessions), ['old']);
  await deck.close();
  fs.writeFileSync(path.join(tmp, 'state.json'), '{"no":"sessions"}');
  await start();
  assert.deepEqual(deck.sessions, {});
  await deck.close();
  fs.writeFileSync(path.join(tmp, 'state.json'), 'garbage');
  await start();
  assert.deepEqual(deck.sessions, {});
});

test('a failed save is logged, not thrown', async () => {
  const log = quietLog();
  fs.writeFileSync(path.join(tmp, 'blocker'), '');
  await start({ log, dir: path.join(tmp, 'blocker', 'sub'), statePath: path.join(tmp, 'blocker', 'sub', 'state.json') });
  deck.saveNow();
  assert.match(log.error.mock.calls[0][0], /save failed/);
});

test('refresh: dead process ends the session, moved-on transcript ends waiting', async () => {
  const transcript = path.join(tmp, 't.jsonl');
  fs.writeFileSync(transcript, '');
  const isAlive = vi.fn((pid) => pid !== 666);
  await start({ isAlive });
  await event(ev('UserPromptSubmit', { sessionId: 'dead', pid: 666 }));
  await event(ev('Notification', { sessionId: 'wait', pid: 1, transcript, notificationType: 'permission_prompt', message: 'perm', ts: Date.now() - 10_000 }));
  await event(ev('Notification', { sessionId: 'still', pid: 1, transcript: path.join(tmp, 'missing.jsonl'), notificationType: 'permission_prompt' }));
  await event(ev('SessionStart', { sessionId: 'nocwd', cwd: '' }));
  await deck.refresh();
  assert.equal(deck.sessions.dead.status, 'ended');
  assert.ok(deck.sessions.dead.endedAt);
  assert.equal(deck.sessions.wait.status, 'working');
  assert.equal(deck.sessions.wait.waitingReason, '');
  assert.equal(deck.sessions.still.status, 'waiting');
  assert.equal(deck.sessions.nocwd.branch, '');
  const v = deck.snapshot().version;
  await deck.refresh(); // nothing new
  assert.equal(deck.snapshot().version, v);
});

test('refresh runs once at a time and logs failures', async () => {
  const log = quietLog();
  let release;
  const locate = vi.fn(() => new Promise((r) => { release = () => r({ locations: new Map(), currentDesktop: [] }); }));
  await start({ locate, log });
  const first = deck.refresh();
  await tick(5);
  await deck.refresh(); // skipped while the first one runs
  assert.equal(locate.mock.calls.length, 1);
  release();
  await first;
  locate.mockRejectedValueOnce(new Error('osascript hung'));
  await deck.refresh();
  assert.match(log.error.mock.calls[0][0], /refresh failed/);
});

test('timers: ping every 20 s, refresh every 10 s; close stops them and ends streams', async () => {
  vi.useFakeTimers();
  const locate = vi.fn(async () => ({ locations: new Map(), currentDesktop: [] }));
  const d = createDeck({ cfg, statePath: path.join(tmp, 's.json'), dir: tmp, locate, log: quietLog(), roots: [], historyPath: path.join(tmp, 'h.jsonl') });
  const client = { write: vi.fn(), end: vi.fn() };
  d.clients.add(client);
  d.startTimers();
  await vi.advanceTimersByTimeAsync(20_000);
  assert.ok(client.write.mock.calls.some((c) => c[0].startsWith('event: ping')));
  assert.equal(locate.mock.calls.length, 2);
  await d.close();
  assert.equal(client.end.mock.calls.length, 1);
  await vi.advanceTimersByTimeAsync(30_000);
  assert.equal(locate.mock.calls.length, 2);
});

const facts = (over = {}) => ({ activityAt: 5, context: 1234, model: 'm', asks: true, interruptedAt: 0, tool: { name: 'Bash', label: 'Run tests', detail: 'npm test', state: 'ask' }, ...over });

test('refresh adds what the transcript and the checkout say', async () => {
  const read = vi.fn(async () => facts());
  const git = { dirty: 2, ahead: 0, behind: 0, pr: null };
  await start({
    transcripts: { read, usage: vi.fn(async () => null) },
    subagentsOf: vi.fn(async () => ({ list: [{ id: 'x', type: 'Explore', description: 'd' }], activityAt: 9 })),
    gitState: vi.fn(async () => git),
  });
  await event(ev('UserPromptSubmit', { prompt: 'x', transcript: '/t/s1.jsonl' }));
  await tick();
  let s = deck.sessions.s1;
  assert.equal(s.activityAt, 9); // the subagent wrote last
  assert.equal(s.context, 1234);
  assert.equal(s.tool.label, 'Run tests');
  assert.deepEqual(s.subagents, [{ id: 'x', type: 'Explore', description: 'd' }]);
  assert.deepEqual(s.git, git);
  assert.equal(s.asks, false); // a question only counts once the turn is finished
  await event(ev('Stop', { transcript: '/t/s1.jsonl' }));
  await tick();
  assert.equal(deck.sessions.s1.asks, true);
  const v = deck.snapshot().version;
  await deck.refresh();
  await tick();
  assert.equal(deck.snapshot().version, v); // nothing new, nothing sent
});

test('a turn stopped with Esc goes back to idle, but not a turn that started after the interrupt', async () => {
  const t0 = Date.now();
  let t = facts({ interruptedAt: 0 });
  await start({ transcripts: { read: vi.fn(async () => t), usage: vi.fn(async () => null) } });
  await event(ev('UserPromptSubmit', { prompt: 'x', transcript: '/t/s1.jsonl', ts: t0 - 2000 }));
  await tick();
  assert.equal(deck.sessions.s1.status, 'working');
  t = facts({ interruptedAt: t0 - 1000 });
  await deck.refresh();
  assert.equal(deck.sessions.s1.status, 'idle');
  assert.equal(deck.sessions.s1.interrupted, true);
  await event(ev('UserPromptSubmit', { prompt: 'weiter', transcript: '/t/s1.jsonl', ts: t0 })); // the transcript still ends with the old interrupt
  await tick();
  assert.equal(deck.sessions.s1.status, 'working');
  assert.equal(deck.sessions.s1.interrupted, false);
});

test('a failing checkout lookup and a session that vanished meanwhile are ignored', async () => {
  let release;
  const gitState = vi.fn().mockRejectedValueOnce(new Error('git broke')).mockImplementation(() => new Promise((r) => { release = r; }));
  await start({ gitState });
  await event(ev('UserPromptSubmit', { prompt: 'x' }));
  await tick();
  assert.equal(deck.sessions.s1.git, undefined);
  await deck.refresh();
  delete deck.sessions.s1;
  release({ dirty: 1 });
  await tick();
  assert.equal(Object.keys(deck.sessions).length, 0);
});

test('history: state changes are recorded and served', async () => {
  await start();
  await event(ev('UserPromptSubmit', { prompt: 'x' }));
  await event(ev('Stop', { asks: true }));
  assert.equal((await fetch(base + '/api/history')).status, 401);
  const h = await (await fetch(base + '/api/history?from=0&key=view-token')).json();
  assert.deepEqual(h.events.map((e) => e.state), ['working', 'asks']);
  assert.equal(h.events[0].project, 'proj');
  assert.equal((await (await fetch(base + '/api/history?key=view-token')).json()).from, 0);
});

test('answerBlock: only a permission prompt with a known pending tool can be answered', () => {
  const ok = { status: 'waiting', waitingKind: 'permission', tool: { name: 'Bash', state: 'ask' } };
  assert.equal(answerBlock(ok), '');
  assert.equal(answerBlock(null), 'unknown-session');
  assert.equal(answerBlock({ ...ok, status: 'working' }), 'not-a-permission-prompt');
  assert.equal(answerBlock({ ...ok, waitingKind: 'dialog' }), 'not-a-permission-prompt');
  assert.equal(answerBlock({ ...ok, tool: null }), 'no-pending-tool');
  assert.equal(answerBlock({ ...ok, tool: { name: 'Bash', state: 'run' } }), 'no-pending-tool');
  assert.equal(answerBlock({ ...ok, tool: { name: 'ExitPlanMode', state: 'ask' } }), 'no-pending-tool');
  assert.equal(answerBlock({ ...ok, tool: { name: 'AskUserQuestion', state: 'ask' } }), 'no-pending-tool');
});

test('answers are off by default and need the control token', async () => {
  const answer = vi.fn(async (s, what) => ({ ok: what === 'allow', reason: what }));
  const read = vi.fn(async () => facts());
  await start({ answer, transcripts: { read, usage: vi.fn(async () => null) } });
  const call = (q, body) => post(`/api/answer?key=view-token${q}`, body);
  await event(ev('UserPromptSubmit', { prompt: 'x', transcript: '/t/s1.jsonl' }));
  await event(ev('Notification', { notificationType: 'permission_prompt', message: 'm', transcript: '/t/s1.jsonl' }));
  await tick();
  assert.equal(deck.snapshot().answers, false);
  let res = await call('&control=ctl', { id: 's1', answer: 'allow' });
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { ok: false, reason: 'answers-off' });

  cfg.allowAnswers = true;
  assert.equal((await call('&control=ctl', { id: 's1', answer: 'allow' })).status, 403); // no control token configured
  cfg.controlToken = 'ctl';
  try {
    assert.equal(deck.snapshot().answers, true);
    res = await call('', { id: 's1', answer: 'allow' });
    assert.deepEqual([res.status, (await res.json()).reason], [403, 'no-control-token']);
    assert.equal((await call('&control=view-token', { id: 's1', answer: 'allow' })).status, 403);
    assert.equal((await post('/api/answer?control=ctl', { id: 's1', answer: 'allow' })).status, 401); // the view key is needed as well
    res = await call('&control=ctl', { id: 'nope', answer: 'allow' });
    assert.deepEqual([res.status, (await res.json()).reason], [409, 'unknown-session']);
    assert.equal(answer.mock.calls.length, 0);

    res = await call('&control=ctl', { id: 's1', answer: 'allow' });
    assert.deepEqual([res.status, await res.json()], [200, { ok: true, reason: 'allow' }]);
    assert.equal(answer.mock.calls[0][0].id, 's1');
    res = await post('/api/answer?key=view-token', { id: 's1', answer: 'deny' }, { 'X-Deck-Control': 'ctl' }); // header instead of query
    assert.equal(res.status, 409);

    await event(ev('UserPromptSubmit', { prompt: 'y', transcript: '/t/s1.jsonl' })); // no longer waiting
    res = await call('&control=ctl', { id: 's1', answer: 'allow' });
    assert.deepEqual([res.status, (await res.json()).reason], [409, 'not-a-permission-prompt']);
  } finally { delete cfg.allowAnswers; delete cfg.controlToken; }
});

test('count: token use lands in the snapshot once, errors are logged', async () => {
  const dir = path.join(tmp, 'projects');
  fs.mkdirSync(path.join(dir, 'p'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'p', 's.jsonl'), '');
  const buckets = new Map([[Date.now(), 42]]);
  const usage = vi.fn(async () => ({ cwd: '/code/app', buckets }));
  const log = quietLog();
  const gitRepo = vi.fn(async (cwd) => (cwd === '/code/app' ? 'app-repo' : ''));
  await start({ roots: [{ profile: 'main', dir }], transcripts: { read: vi.fn(async () => null), usage }, gitRepo, log });
  await deck.count();
  assert.deepEqual(deck.snapshot().usage, { profiles: { main: { h5: 42, day: 42 } }, projects: { 'app-repo': 42 } });
  const v = deck.snapshot().version;
  await Promise.all([deck.count(), deck.count()]); // the second call sees the first one running
  assert.equal(deck.snapshot().version, v);
  usage.mockResolvedValue({ cwd: '', buckets });
  await deck.count();
  assert.deepEqual(deck.snapshot().usage.projects, { '?': 42 });
  usage.mockRejectedValueOnce(new Error('disk'));
  await deck.count();
  assert.match(log.error.mock.calls[0][0], /usage failed/);
});

test('the wall: every dashboard gets the view, the key order and the build; /api/wall switches it', async () => {
  fs.mkdirSync(path.join(tmp, 'dist'));
  fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify({ sessions: {}, wall: 'nonsense' }));
  await start();
  assert.equal(deck.snapshot().wall, 'auto'); // an unknown saved view falls back
  assert.equal(deck.snapshot().build, 0); // dashboard not built
  fs.writeFileSync(path.join(tmp, 'dist', 'index.html'), '<html>');
  assert.ok(deck.snapshot().build > 0);

  await event(ev('UserPromptSubmit', { sessionId: 'work' }));
  await event(ev('Notification', { sessionId: 'perm', notificationType: 'permission_prompt', message: 'm' }));
  await event(ev('Stop', { sessionId: 'done' }));
  assert.deepEqual(deck.snapshot().order, ['perm', 'work', 'done']); // red, blue, green like the Stream Deck keys

  const wallPost = (body) => post('/api/wall?key=view-token', body);
  assert.equal((await post('/api/wall?key=wrong', { next: true })).status, 401);
  await tick(50); // the refresh the events started has reported the checkout
  const v = deck.snapshot().version;
  let res = await wallPost({ next: true });
  assert.deepEqual([res.status, await res.json()], [200, { ok: true, view: 'liste' }]);
  assert.equal(deck.snapshot().wall, 'liste');
  assert.equal(deck.snapshot().version, v + 1);
  res = await wallPost({ view: 'liste' });
  assert.equal(res.status, 200);
  assert.equal(deck.snapshot().version, v + 1); // same view: nothing sent
  res = await wallPost({ view: 'board' });
  assert.deepEqual([res.status, await res.json()], [400, { ok: false, reason: 'unknown-view' }]);

  deck.saveNow();
  await deck.close();
  await start();
  assert.equal(deck.snapshot().wall, 'liste'); // survives a restart
});

test('refresh keeps the question a finished turn ends with', async () => {
  const read = vi.fn(async () => ({ ...facts(), question: 'Passt das so?' }));
  await start({ transcripts: { read, usage: vi.fn(async () => null) } });
  await event(ev('Stop', { transcript: '/t/s1.jsonl' }));
  await tick();
  assert.equal(deck.sessions.s1.question, 'Passt das so?');
  read.mockImplementation(async () => ({ ...facts(), question: undefined }));
  await deck.refresh();
  assert.equal(deck.sessions.s1.question, '');
  await event(ev('UserPromptSubmit', { prompt: 'weiter' }));
  assert.equal(deck.sessions.s1.question, '');
});

test('a Stop while background helpers run keeps the session working, also when the hook does not say so', async () => {
  let running = [{ id: 'h1', type: 'Explore', description: 'd', background: true }, { id: 'f', type: 'Plan', description: '', background: false }];
  await start({
    transcripts: { read: vi.fn(async () => facts({ asks: false })), usage: vi.fn(async () => null) },
    subagentsOf: vi.fn(async () => ({ list: running, activityAt: Date.now() })),
  });
  await event(ev('UserPromptSubmit', { prompt: 'x', transcript: '/t/s1.jsonl' }));
  await event(ev('Stop', { transcript: '/t/s1.jsonl' })); // no helpers field: the subagent files decide
  await tick();
  assert.equal(deck.sessions.s1.status, 'working');
  assert.equal(deck.sessions.s1.background, true);
  assert.equal(deck.sessions.s1.subagents.length, 2);
  // what the hook says wins over the files
  await event(ev('Stop', { transcript: '/t/s1.jsonl', helpers: 0 }));
  assert.equal(deck.sessions.s1.status, 'done');
  running = [];
  await event(ev('UserPromptSubmit', { prompt: 'y' }));
  await event(ev('Stop', { helpers: 2 }));
  await tick();
  assert.equal(deck.sessions.s1.status, 'working'); // within the grace time
  deck.sessions.s1.activityAt = 1; deck.sessions.s1.finishedAt = 1;
  await deck.refresh();
  assert.equal(deck.sessions.s1.status, 'working'); // the transcript facts set activityAt again
});

test('Ring: the bridge reports cameras and events, the wall gets them, pictures are passed on', async () => {
  // a stand-in for the Ring bridge
  const bridge = http.createServer((req, res) => {
    if (req.url === '/snapshot/7') { res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end('JPEG'); }
    if (req.url === '/stream/7') { res.writeHead(200, { 'Content-Type': 'video/mp4' }); return res.end('MP4'); }
    res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}');
  });
  await new Promise((r) => bridge.listen(0, '127.0.0.1', r));
  try {
    await start({ cfg: { ...cfg, ringPort: bridge.address().port } });
    assert.deepEqual(deck.snapshot().ring, { cameras: [], alert: null });
    const ring = (body, token = 'in-token') => post('/api/ring', body, { Authorization: `Bearer ${token}` });
    assert.equal((await ring({ cameras: [] }, 'wrong')).status, 401);
    const v = deck.snapshot().version;
    assert.equal((await ring({ cameras: [{ id: 7, name: 'Klingel', doorbell: true }] })).status, 204);
    assert.deepEqual(deck.snapshot().ring.cameras, [{ id: '7', name: 'Klingel', doorbell: true }]);
    assert.equal(deck.snapshot().version, v + 1);
    await ring({ cameras: [{ id: 7, name: 'Klingel', doorbell: true }] }); // nothing new, nothing sent
    assert.equal(deck.snapshot().version, v + 1);
    await ring({ event: { camera: '7', kind: 'ding' } });
    assert.equal(deck.snapshot().ring.alert.kind, 'ding');

    assert.equal((await fetch(`${base}/api/ring/stream/7?key=wrong`)).status, 401);
    let res = await fetch(`${base}/api/ring/snapshot/7?key=view-token`);
    assert.deepEqual([res.status, res.headers.get('content-type'), await res.text()], [200, 'image/jpeg', 'JPEG']);
    res = await fetch(`${base}/api/ring/stream/7?key=view-token`);
    assert.deepEqual([res.headers.get('content-type'), await res.text()], ['video/mp4', 'MP4']);
    assert.equal((await fetch(`${base}/api/ring/stream/9?key=view-token`)).status, 404);

    assert.deepEqual(await (await post('/api/wall?key=view-token', { toggle: 'kameras' })).json(), { ok: true, view: 'kameras' });
    assert.deepEqual(await (await post('/api/wall?key=view-token', { toggle: 'kameras' })).json(), { ok: true, view: 'auto' });
  } finally { await new Promise((r) => bridge.close(r)); }
  // the bridge is gone
  const res = await fetch(`${base}/api/ring/snapshot/7?key=view-token`);
  assert.equal(res.status, 502);
});

test('a session is called what its terminal tab is called', async () => {
  await start({ locate: vi.fn(async (list) => ({ locations: new Map(list.map((s) => [s.id, { app: 'iTerm', name: 'Meta Ads' }])), currentDesktop: [] })) });
  await event(ev('UserPromptSubmit', { prompt: 'x', title: 'Vom Hook' }));
  await tick(50);
  assert.equal(deck.sessions.s1.title, 'Meta Ads');
  await event(ev('Stop', { title: 'Vom Hook' }));
  await tick(50);
  assert.equal(deck.sessions.s1.title, 'Meta Ads');
});
