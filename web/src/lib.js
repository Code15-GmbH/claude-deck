// Pure helpers of the dashboard (no DOM, no React), unit-tested in test/web-lib.test.mjs.

export const PROFILES = {
  main: { label: 'Normal', color: 'var(--p-main)' },
  'code15-belege': { label: 'Belege', color: 'var(--p-belege)' },
  planni: { label: 'Planung', color: 'var(--p-planni)' },
};
export const profileOf = (name) => PROFILES[name] || { label: name, color: 'var(--p-other)' };

export function ago(ms) {
  if (ms < 45e3) return 'gerade eben';
  const m = Math.round(ms / 60e3);
  if (m < 60) return `vor ${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `vor ${h} h ${m % 60 ? `${m % 60} min` : ''}`.trim() : `vor ${Math.floor(h / 24)} T`;
}

export function span(ms) {
  const m = Math.floor(ms / 60e3);
  if (m < 1) return `${Math.max(1, Math.round(ms / 1e3))} s`;
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

// done/waiting and not cleared by hand (same rule as server/store.mjs)
export const needsYou = (s) => (s.status === 'done' || s.status === 'waiting') && !s.ackedAt;

export function board(sessions) {
  const attention = sessions.filter(needsYou)
    .sort((a, b) => (b.attentionAt || 0) - (a.attentionAt || 0));
  const working = sessions.filter((s) => s.status === 'working')
    .sort((a, b) => (b.turnStartedAt || 0) - (a.turnStartedAt || 0));
  const quiet = sessions.filter((s) => s.status !== 'working' && !needsYou(s))
    .sort((a, b) => Math.max(b.updatedAt, b.ackedAt || 0) - Math.max(a.updatedAt, a.ackedAt || 0)).slice(0, 12);
  return { attention, working, quiet };
}

export function where(s) {
  const l = s.location || {};
  const parts = [l.app || '?'];
  if (l.gone) parts.push('Tab geschlossen');
  else {
    if (l.desktop) parts.push(l.desktop);
    if (l.tab) parts.push(`Tab ${l.tab}`);
    if (!l.desktop && l.tty) parts.push(l.tty);
  }
  return parts.join(' · ');
}

export const STATUS_LABEL = { done: 'FERTIG', asks: 'FRAGE', waiting: 'FREIGABE', working: 'IN ARBEIT', idle: 'BEREIT', ended: 'ENDE' };

export function when(s, now) {
  const since = s.attentionAt ? now - s.attentionAt : 0;
  if (s.status === 'done') return s.asks && !s.ackedAt ? `fragt ${ago(since).replace('vor ', 'seit ')}` : `fertig ${ago(since)}`;
  if (stalled(s, now)) return `still seit ${span(now - s.activityAt)}`;
  if (s.status === 'waiting') return `wartet ${ago(since).replace('vor ', 'seit ')}`;
  if (s.status === 'working') return `läuft seit ${span(now - (s.turnStartedAt || s.updatedAt))}`;
  if (s.status === 'ended') return `beendet ${ago(now - (s.endedAt || s.updatedAt))}`;
  return `offen seit ${span(now - s.startedAt)}`;
}

// --- network view ------------------------------------------------------------
// The project a session belongs to: the repository the server found, else the folder.
// A worktree under <repo>/.claude/worktrees counts for its repo even before the server looked.
export const projectOf = (s) => s.repo || (s.cwd || '').match(/([^/]+)\/\.claude\/worktrees\//)?.[1] || s.project || '?';

// Zoom of the network stage: scale k and offset x/y in px. zoomAt keeps the point `at` (the
// cursor, the middle between two fingers) where it is while the scale changes.
export const ZOOM_MIN = 0.4, ZOOM_MAX = 4;
export function zoomAt(view, at, factor) {
  const k = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, view.k * factor));
  const f = k / view.k;
  return { k, x: at.x - (at.x - view.x) * f, y: at.y - (at.y - view.y) * f };
}

// What a node shows (same rule as displayState in server/store.mjs): a finished turn whose
// answer ends with a question is "asks", and a finished session that was checked off is idle again.
export function stateOf(s) {
  if (s.status === 'done') return s.ackedAt ? 'idle' : s.asks ? 'asks' : 'done';
  return s.status;
}
const RANK = { waiting: 4, asks: 3, working: 2, done: 1, idle: 0 };

// A working session whose transcript (and subagents) wrote nothing for this long probably hangs.
export const STALL_MS = 10 * 60e3;
export const stalled = (s, now) => s.status === 'working' && s.activityAt > 0 && now - s.activityAt > STALL_MS;

/** 0 to 3: how long a permission prompt or a question has been waiting (2, 10, 30 minutes). */
export function urgency(s, now) {
  const state = stateOf(s);
  if ((state !== 'waiting' && state !== 'asks') || s.ackedAt) return 0;
  const age = now - (s.attentionAt || now);
  return age > 30 * 60e3 ? 3 : age > 10 * 60e3 ? 2 : age > 2 * 60e3 ? 1 : 0;
}

const TOOL = { Bash: 'Shell:', Read: 'liest', Edit: 'bearbeitet', MultiEdit: 'bearbeitet', Write: 'schreibt', NotebookEdit: 'bearbeitet', Grep: 'sucht', Glob: 'sucht', Agent: 'Helfer:', Task: 'Helfer:', WebFetch: 'lädt', WebSearch: 'recherchiert', Skill: 'Skill:' };
/** What a working or waiting session is on: "Shell: Run tests", "bearbeitet store.mjs". */
export function activity(s) {
  const t = s.tool;
  if (!t || (s.status !== 'working' && s.status !== 'waiting')) return '';
  const name = TOOL[t.name] || (t.name.startsWith('mcp__') ? `${t.name.split('__').slice(1).join(' ')}:` : `${t.name}:`);
  return t.label ? `${name} ${t.label}` : name.replace(/:$/, '');
}

export const tokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace('.', ',')} Mio` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n || 0));

/**
 * Context of a session: tokens, window and percent. The window comes from the Stop hook; without
 * it, more than 200k tokens can only be a 1M window, and below that the percentage stays open.
 */
export function contextOf(s) {
  if (!s.context) return null;
  const window = s.contextWindow || (s.context > 200e3 ? 1e6 : 0);
  return { tokens: s.context, window, pct: window ? Math.round((s.context / window) * 100) : null };
}

/** Short marks for the checkout: uncommitted files, unpushed commits, the pull request and its checks. */
export function gitBadges(s) {
  const g = s.git;
  if (!g) return [];
  const out = [];
  if (g.dirty) out.push({ kind: 'dirty', text: `${g.dirty} offen` });
  if (g.ahead) out.push({ kind: 'ahead', text: `${g.ahead} nicht gepusht` });
  if (g.pr) {
    const kind = g.pr.state === 'MERGED' ? 'merged' : g.pr.state === 'CLOSED' ? 'closed' : g.pr.checks || 'open';
    const note = { merged: 'gemergt', closed: 'geschlossen', fail: 'CI rot', pending: 'CI läuft', pass: 'CI grün', open: 'offen' }[kind];
    out.push({ kind, text: `PR #${g.pr.number} ${g.pr.state === 'DRAFT' ? 'Entwurf, ' : ''}${note}` });
  }
  return out;
}

/**
 * The day as rows of coloured segments. `history` is the answer of /api/history: the state each
 * session had at `from` plus every change since. Idle and ended stretches are not drawn.
 * totals: ms all sessions together spent working, waiting for a permission, with an open
 * question, and finished but not picked up.
 */
export function timeline(history, to) {
  const DRAWN = new Set(['working', 'waiting', 'asks', 'done']);
  const rows = new Map();
  const totals = { working: 0, waiting: 0, asks: 0, done: 0 };
  const row = (e) => {
    if (!rows.has(e.id)) rows.set(e.id, { id: e.id, project: e.project || '?', profile: e.profile || 'main', title: '', segments: [], open: null });
    const r = rows.get(e.id);
    if (e.title) r.title = e.title;
    return r;
  };
  const close = (r, at) => {
    if (r.open && at > r.open.start) { r.segments.push({ ...r.open, end: at }); totals[r.open.state] += at - r.open.start; }
    r.open = null;
  };
  for (const e of history.before || []) { const r = row(e); if (DRAWN.has(e.state)) r.open = { state: e.state, start: history.from }; }
  for (const e of history.events || []) { const r = row(e); close(r, e.t); if (DRAWN.has(e.state)) r.open = { state: e.state, start: e.t }; }
  const list = [];
  for (const r of rows.values()) {
    close(r, to);
    if (r.segments.length) list.push({ id: r.id, project: r.project, profile: r.profile, title: r.title, segments: r.segments });
  }
  list.sort((a, b) => a.project.localeCompare(b.project, 'de') || a.segments[0].start - b.segments[0].start);
  return { rows: list, totals, start: Math.min(to, ...list.map((r) => r.segments[0].start)) };
}

const GAP = 0.7; // free slots between two projects on the ring
const PROJECT_RINGS = [0.42, 0.56, 0.3, 0.66]; // distances of a project from the hub, in order of preference
const SUB_ANGLES = [25, -25, 55, -55, 80, -80].map((d) => (d * Math.PI) / 180);
const STAGGER_FROM = 9; // from this many agents on, neighbours alternate between two rings

/**
 * Radial net: hub in the middle, one node per project around it, the project's sessions
 * further out in the same sector. Sectors are as wide as the project has sessions, and the
 * order is by name, so a node only moves when sessions come or go. Ended sessions are left out.
 * `em` is the font size of the stage in px: it says how much room labels and project names need.
 */
export function network(sessions, { width, height, em = 16 }) {
  const live = sessions.filter((s) => s.status !== 'ended');
  const groups = new Map();
  for (const s of live) groups.set(projectOf(s), [...(groups.get(projectOf(s)) || []), s]);
  const names = [...groups.keys()].sort((a, b) => a.localeCompare(b, 'de'));
  const cx = width / 2, cy = height / 2;
  const rx = Math.max(width * 0.2, width / 2 - em * 12 - 28);
  const ry = Math.max(height * 0.22, height / 2 - em * 4.6); // room for a label of three lines above and below
  const slot = (2 * Math.PI) / (live.length + names.length * GAP || 1);
  const stagger = live.length >= STAGGER_FROM;
  const point = (angle, f) => ({ x: Math.round(cx + Math.cos(angle) * rx * f), y: Math.round(cy + Math.sin(angle) * ry * f) });

  const projects = [], agents = [];
  let at = -Math.PI / 2;
  for (const name of names) {
    const list = groups.get(name).sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0) || String(a.id).localeCompare(String(b.id)));
    const sector = (list.length + GAP) * slot;
    const state = list.map(stateOf).sort((a, b) => RANK[b] - RANK[a])[0];
    // nearest distance from the hub at which the name does not sit on a project placed before
    const wide = (name.length * 0.55 + 4.5) * em;
    const spots = PROJECT_RINGS.map((f) => point(at + sector / 2, f));
    const free = spots.find((p) => !projects.some((q) => Math.abs(p.x - q.x) < (wide + q.wide) / 2 && Math.abs(p.y - q.y) < em * 2.4));
    projects.push({ name, ...(free || spots[0]), wide, count: list.length, working: list.filter((s) => s.status === 'working').length, state });
    list.forEach((s, j) => {
      const angle = at + (GAP / 2 + j + 0.5) * slot;
      const cos = Math.cos(angle);
      const inner = stagger && agents.length % 2 === 1;
      // beside the dot on the flanks; above or below it at the top and bottom, and on the inner
      // ring everywhere, where a label beside the dot would run into the outer neighbour
      const side = !inner && cos > 0.6 ? 'right' : !inner && cos < -0.6 ? 'left' : Math.sin(angle) < 0 ? 'top' : 'bottom';
      const pos = point(angle, inner ? 0.74 : 1);
      // running subagents fan out on the side of the dot that the label leaves free
      const away = { right: Math.PI, left: 0, top: Math.PI / 2, bottom: -Math.PI / 2 }[side];
      const subs = (s.subagents || []).slice(0, SUB_ANGLES.length).map((a, i) => ({
        ...a, x: Math.round(pos.x + Math.cos(away + SUB_ANGLES[i]) * em * 2), y: Math.round(pos.y + Math.sin(away + SUB_ANGLES[i]) * em * 2),
      }));
      agents.push({ id: s.id, s, project: name, state: stateOf(s), side, ...pos, subs });
    });
    at += sector;
  }
  return { hub: { x: Math.round(cx), y: Math.round(cy) }, projects, agents };
}
