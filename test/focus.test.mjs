import assert from 'node:assert/strict';
import { beforeEach, test, vi } from 'vitest';

const cp = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock('node:child_process', () => cp);
const { answerSession, focusSession } = await import('../server/focus.mjs');

/** Next osascript call answers with (err, stdout, stderr). */
const answer = (err, stdout = '', stderr = '') => cp.execFile.mockImplementationOnce((cmd, args, opts, cb) => cb(err, stdout, stderr));
beforeEach(() => cp.execFile.mockReset());

test('unknown session', async () => {
  assert.deepEqual(await focusSession(null), { ok: false, reason: 'unknown-session' });
});

test('iTerm2 session: selects it by unique id', async () => {
  answer(null, 'ok\n');
  assert.deepEqual(await focusSession({ term: { itermSession: 'UUID-1' } }), { ok: true, reason: 'iterm' });
  const [cmd, args, opts] = cp.execFile.mock.calls[0];
  assert.equal(cmd, 'osascript');
  assert.equal(args[0], '-e');
  assert.match(args[1], /unique id of s is wanted/);
  assert.equal(args[2], 'UUID-1');
  assert.equal(opts.timeout, 4000);
});

test('iTerm2 answers are mapped to reasons', async () => {
  const s = { term: { itermSession: 'U' } };
  answer(null, 'not-found');
  assert.deepEqual(await focusSession(s), { ok: false, reason: 'tab-closed' });
  answer(null, 'not-running');
  assert.deepEqual(await focusSession(s), { ok: false, reason: 'iterm-not-running' });
  answer(new Error('exec failed'), '', 'not allowed to send Apple events');
  assert.deepEqual(await focusSession(s), { ok: false, reason: 'not allowed to send Apple events' });
  answer(new Error('timeout'));
  assert.deepEqual(await focusSession(s), { ok: false, reason: 'timeout' });
  answer(null, 'something else');
  assert.deepEqual(await focusSession(s), { ok: false, reason: 'osascript-failed' });
});

test('other terminals only get their app activated', async () => {
  answer(null, '');
  assert.deepEqual(await focusSession({ term: { program: 'Apple_Terminal' } }), { ok: true, reason: 'app-only' });
  assert.equal(cp.execFile.mock.calls[0][1][1], 'tell application "Terminal" to activate');
  answer(null, '');
  await focusSession({ term: { program: 'vscode', cursor: true } });
  assert.equal(cp.execFile.mock.calls[1][1][1], 'tell application "Cursor" to activate');
  answer(new Error('x'), '', 'no app');
  assert.deepEqual(await focusSession({ term: { program: 'ghostty' } }), { ok: false, reason: 'no app' });
  answer(null, null, null);
  answer(new Error(''), null, null);
  assert.deepEqual(await focusSession({ term: { program: 'WarpTerminal' } }), { ok: true, reason: 'app-only' });
  assert.deepEqual(await focusSession({ term: { program: 'WarpTerminal' } }), { ok: false, reason: 'osascript-failed' });
});

test('no terminal info', async () => {
  assert.deepEqual(await focusSession({ term: { program: 'tmux' } }), { ok: false, reason: 'no-terminal-info' });
  assert.deepEqual(await focusSession({}), { ok: false, reason: 'no-terminal-info' });
  assert.equal(cp.execFile.mock.calls.length, 0);
});

test('answerSession types the answer into the iTerm2 session', async () => {
  const s = { term: { itermSession: 'U' } };
  assert.deepEqual(await answerSession(null, 'allow'), { ok: false, reason: 'no-iterm-session' });
  assert.deepEqual(await answerSession({ term: {} }, 'allow'), { ok: false, reason: 'no-iterm-session' });
  assert.deepEqual(await answerSession(s, 'maybe'), { ok: false, reason: 'bad-answer' });
  assert.equal(cp.execFile.mock.calls.length, 0);
  answer(null, 'ok\n');
  assert.deepEqual(await answerSession(s, 'allow'), { ok: true, reason: 'allow' });
  const [, args] = cp.execFile.mock.calls[0];
  assert.match(args[1], /write text "1" newline NO/);
  assert.match(args[1], /character id 27/);
  assert.deepEqual(args.slice(2), ['U', 'allow']);
  answer(null, 'ok');
  assert.deepEqual(await answerSession(s, 'deny'), { ok: true, reason: 'deny' });
  answer(null, 'not-found');
  assert.deepEqual(await answerSession(s, 'deny'), { ok: false, reason: 'tab-closed' });
  answer(null, 'not-running');
  assert.deepEqual(await answerSession(s, 'deny'), { ok: false, reason: 'iterm-not-running' });
  answer(new Error('boom'));
  assert.deepEqual(await answerSession(s, 'deny'), { ok: false, reason: 'boom' });
  answer(null, 'odd');
  assert.deepEqual(await answerSession(s, 'deny'), { ok: false, reason: 'osascript-failed' });
});

test('Herdr session: shows its terminal in the Herdr window and brings Herdr to the front', async () => {
  const s = { term: { program: 'ghostty', herdr: 't5', itermSession: 'ignored' } };
  answer(null, '{"ok":true}'); answer(null, '{"onscreen":true}'); answer(null, '');
  assert.deepEqual(await focusSession(s), { ok: true, reason: 'herdr' });
  const [cmd, args] = cp.execFile.mock.calls[0];
  assert.match(cmd, /herdr-app$/);
  assert.deepEqual(args, ['do', 'agent.focus', '--terminal', 't5']);
  assert.match(cp.execFile.mock.calls[1][0], /\.bin\/spaces$/);
  assert.deepEqual(cp.execFile.mock.calls[1][1], ['--onscreen', 'dev.herdr.app']);
  assert.equal(cp.execFile.mock.calls[2][0], 'osascript');
  assert.match(cp.execFile.mock.calls[2][1][1], /dev\.herdr\.app/);

  // the link in ~/.local/bin is missing: the app bundle answers; the helper is missing: plain activate
  cp.execFile.mockReset();
  answer(new Error('spawn herdr-app ENOENT')); answer(null, '{"ok":true}'); answer(new Error('ENOENT')); answer(null, '');
  assert.deepEqual(await focusSession(s), { ok: true, reason: 'herdr' });
  assert.match(cp.execFile.mock.calls[1][0], /Herdr\.app/);
  assert.equal(cp.execFile.mock.calls[3][0], 'osascript');
});

test('Herdr on another desktop: the window is minimized and reopened, which takes the desktop along', async () => {
  const s = { term: { herdr: 't5' } };
  answer(null, '{"ok":true}'); answer(null, '{"onscreen":false}'); answer(null, '{"ok":true}'); answer(null, '');
  assert.deepEqual(await focusSession(s, { pause: 0 }), { ok: true, reason: 'herdr' });
  assert.deepEqual(cp.execFile.mock.calls[2][1], ['do', 'window.minimize']);
  assert.deepEqual(cp.execFile.mock.calls[3].slice(0, 2), ['open', ['-b', 'dev.herdr.app']]);
  answer(null, '{"ok":true}'); answer(null, '{"onscreen":false}'); answer(null, ''); answer(new Error('nope'), '', '');
  assert.deepEqual(await focusSession(s, { pause: 0 }), { ok: false, reason: 'nope' });
  answer(null, '{"ok":true}'); answer(null, '{"onscreen":false}'); answer(null, ''); answer(new Error(''), '', '');
  assert.deepEqual(await focusSession(s, { pause: 0 }), { ok: false, reason: 'open-failed' });
});

test('Herdr failures are mapped to reasons', async () => {
  const s = { term: { herdr: 't9' } };
  answer(new Error('exit 1'), '{"error":"no running terminal \\"t9\\""}');
  assert.deepEqual(await focusSession(s), { ok: false, reason: 'tab-closed' });
  answer(new Error('ENOENT')); answer(new Error('ENOENT'));
  assert.deepEqual(await focusSession(s), { ok: false, reason: 'herdr-not-installed' });
  answer(new Error('exit 1'), '{"error":"no window"}');
  assert.deepEqual(await focusSession(s), { ok: false, reason: 'no window' });
  answer(new Error('exit 1'), 'plain');
  assert.deepEqual(await focusSession(s), { ok: false, reason: 'exit 1' });
  answer(null, '{"ok":true}'); answer(null, '{"onscreen":true}'); answer(new Error('x'), '', 'not allowed');
  assert.deepEqual(await focusSession(s), { ok: false, reason: 'not allowed' });
  answer(null, '{"ok":true}'); answer(null, '{"onscreen":true}'); answer(new Error(''), '', '');
  assert.deepEqual(await focusSession(s), { ok: false, reason: 'osascript-failed' });
});
