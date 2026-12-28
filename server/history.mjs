// Remembers when each session changed its state, so the dashboard can draw the day:
// ~/.claude-deck/history.jsonl, one line per change, kept for 14 days.
//   { t, id, project, profile, title, state }   state as in store.mjs displayState()
import fs from 'node:fs';

const KEEP_MS = 14 * 86400e3;

export function createHistory({ file, now = Date.now, log = console } = {}) {
  let events = [];
  try {
    const all = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    events = all.filter((e) => e.t > now() - KEEP_MS);
    if (events.length !== all.length) fs.writeFileSync(file, events.map((e) => JSON.stringify(e) + '\n').join(''), { mode: 0o600 });
  } catch {}
  const last = new Map(events.map((e) => [e.id, e]));

  return {
    /** Notes the state of a session; writes only when it differs from the last one noted. */
    record(s, state) {
      const prev = last.get(s.id);
      if (prev?.state === state) return false;
      if (!prev && state === 'ended') return false;
      const e = { t: now(), id: s.id, project: s.repo || s.project, profile: s.profile, title: s.title || '', state };
      events.push(e);
      last.set(s.id, e);
      try { fs.appendFileSync(file, JSON.stringify(e) + '\n', { mode: 0o600 }); } catch (err) { log.error('history failed:', err.message); }
      return true;
    },
    /** Changes since `from`, and for every session the state it was in at `from`. */
    since(from) {
      const before = {};
      for (const e of events) if (e.t < from) before[e.id] = e;
      return { from, now: now(), before: Object.values(before).filter((e) => e.state !== 'ended'), events: events.filter((e) => e.t >= from) };
    },
  };
}
