// Pure helpers of the dashboard (no DOM, no React), unit-tested in test/web-lib.test.mjs.

export const PROFILES = {
  main: { label: 'Normal', color: 'var(--p-main)' },
  'code15-belege': { label: 'Belege', color: 'var(--p-belege)' },
  planni: { label: 'planni', color: 'var(--p-planni)' },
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
  if (s.status === 'working' && s.background) return `wartet auf Helfer seit ${span(now - (s.finishedAt || s.updatedAt))}`;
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

/** "wartet auf 2 Helfer" for a session whose own turn is over while its helpers still run. */
export const helpers = (s) => { const n = s.subagents?.length || 0; return n ? `wartet auf ${n} Helfer` : 'wartet auf Helfer'; };

const TOOL = { Bash: 'Shell:', Read: 'liest', Edit: 'bearbeitet', MultiEdit: 'bearbeitet', Write: 'schreibt', NotebookEdit: 'bearbeitet', Grep: 'sucht', Glob: 'sucht', Agent: 'Helfer:', Task: 'Helfer:', WebFetch: 'lädt', WebSearch: 'recherchiert', Skill: 'Skill:' };
/** What a working or waiting session is on: "Shell: Run tests", "bearbeitet store.mjs". */
export function activity(s) {
  // its own turn is over: the helpers it started are what is going on
  if (s.status === 'working' && s.background) return helpers(s);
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
export const SUB_MAX = 6; // helpers drawn per session; the last one says how many more there are
/** What a helper's label says: its task, else its kind. */
export const subLabel = (a, minimal = false) => (!minimal && a.description) || a.type || 'Helfer';
const STAGGER_FROM = 9; // from this many agents on, neighbours alternate between two rings

/**
 * Radial net: hub in the middle, one node per project around it, the project's sessions
 * further out in the same sector. Sectors are as wide as the project has sessions, and the
 * order is by name, so a node only moves when sessions come or go. Ended sessions are left out.
 * `em` is the font size of the stage in px: it says how much room labels and project names need.
 */
export function network(sessions, { width, height, em = 16, labelEm = 12 }) {
  const live = sessions.filter((s) => s.status !== 'ended');
  const groups = new Map();
  for (const s of live) groups.set(projectOf(s), [...(groups.get(projectOf(s)) || []), s]);
  const names = [...groups.keys()].sort((a, b) => a.localeCompare(b, 'de'));
  const cx = width / 2, cy = height / 2;
  const rx = Math.max(width * 0.2, width / 2 - em * labelEm - 28); // labelEm: room for a label beside a dot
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
      // running subagents stand in a column on the side of the dot that the label leaves free,
      // each with its own label pointing further away
      const all = s.subagents || [];
      const shown = all.slice(0, SUB_MAX);
      const subs = shown.map((a, i) => {
        const more = i === shown.length - 1 ? all.length - shown.length : 0;
        if (side === 'right' || side === 'left') {
          const dir = side === 'right' ? -1 : 1;
          return { ...a, more, label: dir < 0 ? 'left' : 'right', x: Math.round(pos.x + dir * em * 2.6), y: Math.round(pos.y + (i - (shown.length - 1) / 2) * em * 1.3) };
        }
        return { ...a, more, label: 'right', x: pos.x, y: Math.round(pos.y + (side === 'top' ? 1 : -1) * em * (2.1 + i * 1.3)) };
      });
      agents.push({ id: s.id, s, project: name, state: stateOf(s), side, ...pos, subs });
    });
    at += sector;
  }
  return { hub: { x: Math.round(cx), y: Math.round(cy) }, projects, agents };
}

// --- wall screen ---------------------------------------------------------------
export const WALL_LABEL = { auto: 'Automatik', liste: 'Liste', netz: 'Netz', tag: 'Tag', kameras: 'Kameras' };

// how long the wall shows a camera after its doorbell rang or something moved (as in server/ring.mjs)
export const RING_MS = { ding: 90e3, motion: 45e3 };
/** The camera the wall opens by itself right now: {camera, name, kind, at, left}; null when there is none. */
export function ringAlert(ring, now) {
  const a = ring?.alert;
  const left = a && RING_MS[a.kind] ? RING_MS[a.kind] - (now - a.at) : 0;
  if (left <= 0) return null;
  return { ...a, left, name: (ring.cameras || []).find((c) => c.id === a.camera)?.name || 'Kamera' };
}
export const CLEAR_MS = 30 * 60e3; // a finished session without a question leaves the wall by itself after this long

/**
 * The sessions as the wall shows them: a turn that finished without a question more than
 * `clearMs` ago counts as checked off. Only the wall does this; the board and the Stream Deck
 * keep it until you check it off yourself. clearMs 0 turns it off.
 */
export function wallSessions(sessions, now, clearMs = CLEAR_MS) {
  if (!clearMs) return sessions;
  return sessions.map((s) => (s.status === 'done' && !s.asks && !s.ackedAt && s.attentionAt && now - s.attentionAt > clearMs
    ? { ...s, ackedAt: s.attentionAt + clearMs, cleared: true } : s)); // cleared: still green on the Stream Deck
}

/**
 * What the wall shows, each list in the order of the Stream Deck keys (`order`: session ids):
 * answers (permission prompts, then questions), done, working, quiet. `num` maps a session id
 * to its key number, `level` is the loudest thing open, `oldest` the longest wait among the answers.
 */
export function wall(sessions, order, now) {
  const num = new Map((order || []).map((id, i) => [id, i + 1]));
  const at = (s) => num.get(s.id) || 1e6;
  const live = sessions.filter((s) => s.status !== 'ended').sort((a, b) => at(a) - at(b));
  const of = (state) => live.filter((s) => stateOf(s) === state);
  const answers = [...of('waiting'), ...of('asks')];
  const done = of('done');
  return {
    num, answers, done, working: of('working'), quiet: of('idle'),
    permissions: of('waiting').length,
    questions: of('asks').length,
    level: of('waiting').length ? 'waiting' : answers.length ? 'asks' : 'calm',
    oldest: Math.max(0, ...answers.map((s) => now - (s.attentionAt || now))),
    lastDone: Math.max(0, ...live.map((s) => (s.status === 'done' ? s.attentionAt || 0 : 0))),
  };
}

/** What the wall draws for a view: on "auto" the list while an answer is open, the net otherwise. */
export const wallLayout = (view, model) => (WALL_LABEL[view] && view !== 'auto' ? view : model.answers.length ? 'liste' : 'netz');

/** Short warnings for the wall's footer: red checks, a context that runs full, a session that hangs. */
export function warnings(sessions, now) {
  const out = [];
  for (const s of sessions) {
    if (s.status === 'ended') continue;
    const name = projectOf(s);
    const pr = s.git?.pr;
    if (pr && pr.state !== 'MERGED' && pr.state !== 'CLOSED' && (pr.checks === 'fail' || pr.checks === 'pending')) {
      out.push({ kind: pr.checks, text: `${pr.checks === 'fail' ? 'CI rot' : 'CI läuft'} · ${name} PR #${pr.number}` });
    }
    const c = contextOf(s);
    if (c?.pct >= 80) out.push({ kind: c.pct >= 90 ? 'fail' : 'pending', text: `Kontext ${c.pct} % · ${name}` });
    if (stalled(s, now)) out.push({ kind: 'pending', text: `still seit ${span(now - s.activityAt)} · ${name}` });
  }
  const seen = new Set();
  return out.filter((w) => !seen.has(w.text) && seen.add(w.text)).sort((a, b) => (a.kind === 'fail' ? 0 : 1) - (b.kind === 'fail' ? 0 : 1));
}

/** Token use of the last five hours per profile, as bars relative to the busiest one. */
export function usageBars(usage) {
  const list = Object.entries(usage?.profiles || {}).filter(([, u]) => u.h5 > 0);
  const most = Math.max(1, ...list.map(([, u]) => u.h5));
  return list.map(([name, u]) => ({ name, ...profileOf(name), text: tokens(u.h5), pct: Math.max(2, Math.round((u.h5 / most) * 100)) }));
}

/** "12 min", "1 h 05": a waiting time short enough for the wall. */
export function shortSpan(ms) {
  const m = Math.max(0, Math.floor(ms / 60e3));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}
