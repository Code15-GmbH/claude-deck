// Pure session state logic (no I/O) so it can be tested without a server.
//
// Status per session:
//   idle     session is open, nothing asked yet (or after /clear)
//   working  a prompt was submitted, Claude is on it
//   waiting  Claude needs a decision (permission prompt)
//            (background: its own turn is over, but helpers it started still run and will wake it)
//   done     turn finished -> needs your attention (asks: its answer ends with a question)
//   ended    session closed (SessionEnd, or the claude process is gone)
//
// ackedAt: you cleared a done/waiting strip from the attention bay by hand. The status stays
// truthful; the next prompt, stop or permission prompt brings the session back.
import path from 'node:path';

const clip = (s, n) => {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};

const ENDED_TTL_MS = 12 * 3600e3; // ended strips disappear after 12 h
const STALE_TTL_MS = 3 * 86400e3; // anything silent for 3 days disappears

// a session held as working for its helpers becomes "done" when none ran and nothing was written for this long
export const BACKGROUND_GRACE_MS = 5 * 60e3;

const MACHINE_PROMPT = /^\s*<(task-notification|agent-message|system-reminder|local-command)/;

function isDecision(ev) {
  const type = ev.notificationType || '';
  return type === 'permission_prompt' || type.startsWith('elicitation') || (!type && /permission/i.test(ev.message || ''));
}

export function newSession(ev) {
  return {
    id: ev.sessionId,
    profile: ev.profile || 'main',
    cwd: ev.cwd || '',
    project: ev.cwd ? path.basename(ev.cwd) : '?',
    pid: ev.pid || null,
    transcript: ev.transcript || '',
    term: ev.term || {},
    status: 'idle',
    title: '',
    prompt: '',
    lastMessage: '',
    waitingReason: '',
    waitingKind: '',
    asks: false,
    turns: 0,
    startedAt: ev.ts,
    updatedAt: ev.ts,
    turnStartedAt: null,
    finishedAt: null,
    attentionAt: null,
    ackedAt: null,
    endedAt: null,
    location: null,
    branch: '',
  };
}

/** Applies one hook event. Returns true when something visible changed. */
export function applyEvent(sessions, ev) {
  if (!ev || !ev.sessionId || !ev.event) return false;
  const ts = Number(ev.ts) || Date.now();
  if (ev.event === 'Notification' && !isDecision(ev)) return false; // idle reminders duplicate "done"
  let s = sessions[ev.sessionId];
  if (!s) {
    if (ev.event === 'SessionEnd') return false; // nothing to end
    s = sessions[ev.sessionId] = newSession({ ...ev, ts });
  }
  // keep the freshest facts about the session
  if (ev.cwd) { s.cwd = ev.cwd; s.project = path.basename(ev.cwd); }
  if (ev.profile) s.profile = ev.profile;
  if (ev.pid) s.pid = ev.pid;
  if (ev.transcript) s.transcript = ev.transcript;
  if (ev.term && Object.keys(ev.term).length) s.term = ev.term;
  if (ev.title && !s.termTitle) s.title = clip(ev.title, 120); // the name its terminal tab shows wins (server.mjs)
  s.updatedAt = ts;

  switch (ev.event) {
    case 'SessionStart':
      if (ev.source === 'clear') { s.prompt = ''; s.lastMessage = ''; s.termTitle = ''; s.title = ev.title ? clip(ev.title, 120) : ''; }
      if (ev.source !== 'compact' && s.status !== 'working') s.status = 'idle';
      s.endedAt = null;
      break;
    case 'UserPromptSubmit':
      s.status = 'working';
      // a turn started by the harness (a finished subagent or background task) keeps the user's task on display
      if (ev.prompt && !(MACHINE_PROMPT.test(ev.prompt) && s.prompt)) s.prompt = clip(ev.prompt, 400);
      s.turnStartedAt = ts;
      s.turns += 1;
      s.waitingReason = '';
      s.waitingKind = '';
      s.asks = false;
      s.question = '';
      s.interrupted = false;
      s.background = false;
      s.ackedAt = null;
      s.endedAt = null;
      break;
    case 'Stop':
      s.finishedAt = ts;
      s.waitingReason = '';
      if (ev.lastMessage) s.lastMessage = clip(ev.lastMessage, 400);
      if (ev.prompt && !s.prompt) s.prompt = clip(ev.prompt, 400);
      if (ev.contextWindow) s.contextWindow = Number(ev.contextWindow) || 0;
      // helpers still run in the background and will wake the session: it is not finished.
      // A question to you is shown all the same.
      if (Number(ev.helpers) > 0 && !ev.asks) { s.status = 'working'; s.background = true; break; }
      s.background = false;
      s.status = 'done';
      s.attentionAt = ts;
      s.ackedAt = null;
      s.asks = Boolean(ev.asks);
      break;
    case 'Notification':
      s.status = 'waiting';
      s.attentionAt = ts;
      s.ackedAt = null;
      s.waitingReason = clip(ev.message, 160);
      // only a permission prompt can be answered from the deck; other dialogs have their own choices
      s.waitingKind = (ev.notificationType || '') === 'permission_prompt' || (!ev.notificationType && /permission/i.test(ev.message || '')) ? 'permission' : 'dialog';
      break;
    case 'SessionEnd':
      s.status = 'ended';
      s.endedAt = ts;
      break;
    default:
      return false;
  }
  return true;
}

/**
 * A session held as working for its helpers whose helpers never reported back (killed, crashed):
 * finished after all. Returns true when the session changed.
 */
export function settle(s, now = Date.now()) {
  if (s.status !== 'working' || !s.background || s.subagents?.length) return false;
  if (now - Math.max(s.activityAt || 0, s.finishedAt || 0) < BACKGROUND_GRACE_MS) return false;
  s.background = false;
  s.status = 'done';
  s.attentionAt = now;
  s.ackedAt = null;
  return true;
}

/**
 * The state a session is shown in: its status, except that a finished turn is "asks" when its
 * answer ends with a question, and idle again once it was checked off.
 */
export function displayState(s) {
  if (s.status === 'done') return s.ackedAt ? 'idle' : s.asks ? 'asks' : 'done';
  return s.status;
}

export const needsYou = (s) => (s.status === 'done' || s.status === 'waiting') && !s.ackedAt;

/** Clears a strip from the attention bay (acked = false puts it back). Returns true when something changed. */
export function acknowledge(sessions, id, acked = true, now = Date.now()) {
  const s = sessions[id];
  if (!s || (s.status !== 'done' && s.status !== 'waiting') || Boolean(s.ackedAt) === acked) return false;
  s.ackedAt = acked ? now : null;
  return true;
}

/** Housekeeping; returns true when something was removed. */
export function prune(sessions, now = Date.now()) {
  let changed = false;
  for (const [id, s] of Object.entries(sessions)) {
    const gone = (s.status === 'ended' && now - (s.endedAt || s.updatedAt) > ENDED_TTL_MS) || now - s.updatedAt > STALE_TTL_MS;
    if (gone) { delete sessions[id]; changed = true; }
  }
  return changed;
}

/** Order used by the board: attention bay newest-first, working bay newest-first, cleared strips lead the quiet row. */
export function board(sessions) {
  const list = Object.values(sessions);
  const attention = list.filter(needsYou)
    .sort((a, b) => (b.attentionAt || 0) - (a.attentionAt || 0));
  const working = list.filter((s) => s.status === 'working')
    .sort((a, b) => (b.turnStartedAt || 0) - (a.turnStartedAt || 0));
  const quiet = list.filter((s) => s.status !== 'working' && !needsYou(s))
    .sort((a, b) => Math.max(b.updatedAt, b.ackedAt || 0) - Math.max(a.updatedAt, a.ackedAt || 0));
  return { attention, working, quiet };
}
