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

export const STATUS_LABEL = { done: 'FERTIG', waiting: 'FREIGABE', working: 'IN ARBEIT', idle: 'BEREIT', ended: 'ENDE' };

export function when(s, now) {
  const since = s.attentionAt ? now - s.attentionAt : 0;
  if (s.status === 'done') return `fertig ${ago(since)}`;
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

// What a node shows: a finished session that was checked off is idle again.
export const stateOf = (s) => (s.status === 'done' && s.ackedAt ? 'idle' : s.status);
const RANK = { waiting: 3, working: 2, done: 1, idle: 0 };

const GAP = 0.7; // free slots between two projects on the ring
const PROJECT_RINGS = [0.42, 0.56, 0.3, 0.66]; // distances of a project from the hub, in order of preference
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
  const ry = Math.max(height * 0.22, height / 2 - 64);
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
      const side = cos > 0.6 ? 'right' : cos < -0.6 ? 'left' : Math.sin(angle) < 0 ? 'top' : 'bottom';
      agents.push({ id: s.id, s, project: name, state: stateOf(s), side, ...point(angle, stagger && agents.length % 2 ? 0.74 : 1) });
    });
    at += sector;
  }
  return { hub: { x: Math.round(cx), y: Math.round(cy) }, projects, agents };
}
