// Brings a Claude session's terminal to the front (used by the Stream Deck plugin), and answers
// a permission prompt in it (answerSession, only when the config allows it).
//
// iTerm2: the hook recorded ITERM_SESSION_ID, whose second half is the session's
// `unique id`. AppleScript selects window, tab and session and activates iTerm2.
// macOS then switches to the Mission Control desktop that holds the window, as long as
// "When switching to an application, switch to a Space with open windows" is on
// (System Settings > Desktop & Dock). Other terminals only get "activate app".
//
// Herdr: the hook recorded HC_TERMINAL_ID ("t5"). `herdr-app do agent.focus` shows that terminal's
// space, tab and pane in the Herdr window, then Herdr is brought to the front (see focusHerdr
// for a window on another desktop). Herdr reports
// itself as TERM_PROGRAM=ghostty, so it is told apart by that id.
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const run = (cmd, args, timeout = 4000) => new Promise((resolve) => {
  execFile(cmd, args, { timeout }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || '').trim(), err: String(stderr || err?.message || '').trim() }));
});

const ITERM_FOCUS = `
on run argv
  set wanted to item 1 of argv
  if application "iTerm2" is not running then return "not-running"
  tell application "iTerm2"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if unique id of s is wanted then
            select s
            select t
            select w
            activate
            return "ok"
          end if
        end repeat
      end repeat
    end repeat
  end tell
  return "not-found"
end run`;

// Types the answer to a permission prompt into the session: "1" picks "Yes", Escape declines.
const ITERM_TYPE = `
on run argv
  set wanted to item 1 of argv
  if application "iTerm2" is not running then return "not-running"
  tell application "iTerm2"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if unique id of s is wanted then
            if item 2 of argv is "allow" then
              tell s to write text "1" newline NO
            else
              tell s to write text (character id 27) newline NO
            end if
            return "ok"
          end if
        end repeat
      end repeat
    end repeat
  end tell
  return "not-found"
end run`;

/** Answers the permission prompt of an iTerm2 session without bringing it to the front. Resolves {ok, reason}. */
export async function answerSession(s, answer) {
  const uuid = s?.term?.itermSession;
  if (!uuid) return { ok: false, reason: 'no-iterm-session' };
  if (answer !== 'allow' && answer !== 'deny') return { ok: false, reason: 'bad-answer' };
  const r = await run('osascript', ['-e', ITERM_TYPE, uuid, answer]);
  if (r.ok && r.out === 'ok') return { ok: true, reason: answer };
  if (r.ok && r.out === 'not-found') return { ok: false, reason: 'tab-closed' };
  if (r.ok && r.out === 'not-running') return { ok: false, reason: 'iterm-not-running' };
  return { ok: false, reason: r.err || 'osascript-failed' };
}

const APP_BY_TERM = { 'iTerm.app': 'iTerm2', Apple_Terminal: 'Terminal', vscode: 'Visual Studio Code', WarpTerminal: 'Warp', ghostty: 'Ghostty' };

const HERDR_BINS = [path.join(os.homedir(), '.local', 'bin', 'herdr-app'), '/Applications/Herdr.app/Contents/MacOS/Herdr'];
const HERDR_ID = 'dev.herdr.app';

const HELPER = fileURLToPath(new URL('../.bin/spaces', import.meta.url)); // built by locate.mjs
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function focusHerdr(terminal, { pause = 600 } = {}) {
  let bin = HERDR_BINS[0];
  let r = { ok: false, out: '', err: 'ENOENT' };
  for (bin of HERDR_BINS) {
    r = await run(bin, ['do', 'agent.focus', '--terminal', terminal]);
    if (r.ok || !/ENOENT/.test(r.err)) break; // only a missing binary is worth the next path
  }
  if (!r.ok) {
    const said = `${r.out} ${r.err}`;
    if (/ENOENT/.test(r.err)) return { ok: false, reason: 'herdr-not-installed' };
    if (/no running terminal/i.test(said)) return { ok: false, reason: 'tab-closed' };
    let error = '';
    try { error = JSON.parse(r.out || r.err).error; } catch {}
    return { ok: false, reason: error || r.err || 'herdr-failed' };
  }
  // Herdr's window on another desktop: activating Herdr does not go there when "switch to a
  // Space with open windows" is off, and Herdr has no AppleScript window to select. A window
  // coming back from the Dock does take its desktop along, so it is minimized and reopened.
  const seen = await run(HELPER, ['--onscreen', HERDR_ID]);
  if (seen.ok && /"onscreen":false/.test(seen.out)) {
    await run(bin, ['do', 'window.minimize']);
    await sleep(pause);
    const back = await run('open', ['-b', HERDR_ID]);
    return back.ok ? { ok: true, reason: 'herdr' } : { ok: false, reason: back.err || 'open-failed' };
  }
  const front = await run('osascript', ['-e', `tell application id "${HERDR_ID}" to activate`]);
  return front.ok ? { ok: true, reason: 'herdr' } : { ok: false, reason: front.err || 'osascript-failed' };
}

/** Focuses the terminal of one session. Resolves {ok, reason}. Never throws. */
export async function focusSession(s, opts) {
  if (!s) return { ok: false, reason: 'unknown-session' };
  if (s.term?.herdr) return focusHerdr(s.term.herdr, opts);
  const uuid = s.term?.itermSession;
  if (uuid) {
    const r = await run('osascript', ['-e', ITERM_FOCUS, uuid]);
    if (r.ok && r.out === 'ok') return { ok: true, reason: 'iterm' };
    if (r.ok && r.out === 'not-found') return { ok: false, reason: 'tab-closed' };
    if (r.ok && r.out === 'not-running') return { ok: false, reason: 'iterm-not-running' };
    return { ok: false, reason: r.err || 'osascript-failed' };
  }
  const app = s.term?.cursor ? 'Cursor' : APP_BY_TERM[s.term?.program];
  if (!app) return { ok: false, reason: 'no-terminal-info' };
  const r = await run('osascript', ['-e', `tell application "${app}" to activate`]);
  return r.ok ? { ok: true, reason: 'app-only' } : { ok: false, reason: r.err || 'osascript-failed' };
}
