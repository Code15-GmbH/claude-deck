import { useEffect, useMemo, useState } from 'react';
import { profileOf, span, timeline, tokens } from './lib.js';

// Day view: what the sessions did since midnight (from the server's history), how long they
// waited for you, and the token use per profile and project.

const STATE_LABEL = { working: 'gearbeitet', waiting: 'Freigabe', asks: 'Frage', done: 'fertig, nicht abgeholt' };
const hour = (t) => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

function useHistory(apiKey, now) {
  const [history, setHistory] = useState(null);
  const minute = Math.floor(now / 60e3);
  useEffect(() => {
    const from = new Date(now); from.setHours(0, 0, 0, 0);
    let stale = false;
    fetch(`/api/history?from=${from.getTime()}&key=${encodeURIComponent(apiKey)}`)
      .then((r) => (r.ok ? r.json() : null)).then((j) => { if (j && !stale) setHistory(j); }).catch(() => {});
    return () => { stale = true; };
  }, [apiKey, minute]);
  return history;
}

export default function Day({ apiKey, now, usage }) {
  const history = useHistory(apiKey, now);
  const day = useMemo(() => (history ? timeline(history, Math.max(now, history.now)) : null), [history, now]);
  if (!day) return <section className="day"><div className="empty">Lade den Tag…</div></section>;

  const end = Math.max(now, history.now);
  const start = Math.floor(day.start / 3600e3) * 3600e3;
  const pos = (t) => `${((t - start) / Math.max(1, end - start)) * 100}%`;
  const ticks = [];
  for (let t = start; t < end; t += 3600e3) ticks.push(t);
  const waited = day.totals.waiting + day.totals.asks;
  const profiles = Object.entries(usage?.profiles || {}).filter(([, u]) => u.day || u.h5);
  const projects = Object.entries(usage?.projects || {}).sort((a, b) => b[1] - a[1]);
  const most = projects[0]?.[1] || 1;
  let lastProject = null;

  return (
    <section className="day">
      <div className="day-totals">
        <div className="day-total working"><b>{span(day.totals.working)}</b><small>haben Agents heute gearbeitet</small></div>
        <div className={`day-total waiting ${waited > 30 * 60e3 ? 'much' : ''}`}><b>{span(waited)}</b><small>warteten Freigaben und Fragen auf dich</small></div>
        <div className="day-total done"><b>{span(day.totals.done)}</b><small>lag Fertiges, bis du es abgeholt hast</small></div>
      </div>

      <div className="day-chart">
        <div className="day-axis">
          <span />
          <div className="day-track">{ticks.map((t) => <span key={t} className="tick" style={{ left: pos(t) }}>{hour(t)}</span>)}</div>
        </div>
        {day.rows.length === 0 && <div className="empty">Seit Mitternacht ist noch nichts aufgezeichnet.</div>}
        {day.rows.map((r) => {
          const head = r.project !== lastProject;
          lastProject = r.project;
          return (
            <div key={r.id} className={`day-row ${head ? 'head' : ''}`}>
              <div className="day-label" style={{ '--band': profileOf(r.profile).color }}>
                <span className="day-project">{head ? r.project : ''}</span>
                <span className="day-title">{r.title || 'ohne Titel'}</span>
              </div>
              <div className="day-track">
                {ticks.map((t) => <span key={t} className="grid" style={{ left: pos(t) }} />)}
                {r.segments.map((g) => (
                  <span key={g.start} className={`seg ${g.state}`} style={{ left: pos(g.start), width: `max(2px, calc(${pos(g.end)} - ${pos(g.start)}))` }}
                    title={`${STATE_LABEL[g.state]} ${hour(g.start)}–${hour(g.end)} (${span(g.end - g.start)})`} />
                ))}
              </div>
            </div>
          );
        })}
        <div className="day-legend">
          <span className="working">gearbeitet</span><span className="waiting">Freigabe offen</span><span className="asks">Frage offen</span><span className="done">fertig, nicht abgeholt</span>
        </div>
      </div>

      <div className="day-usage">
        <div className="day-usage-col">
          <h3>Tokens je Profil</h3>
          {profiles.length === 0 && <div className="empty">Noch kein Verbrauch gezählt.</div>}
          {profiles.map(([name, u]) => (
            <div key={name} className="day-profile" style={{ '--band': profileOf(name).color }}>
              <span className="day-profile-name">{profileOf(name).label}</span>
              <span><b>{tokens(u.h5)}</b> in den letzten 5 h</span>
              <span><b>{tokens(u.day)}</b> heute</span>
            </div>
          ))}
          <p className="day-note">Eingabe, Cache-Schreiben und Ausgabe, ohne Cache-Lesen. Wie viel vom Abo-Limit das ist, zeigt nur Claude Code selbst.</p>
        </div>
        <div className="day-usage-col">
          <h3>Tokens je Projekt, heute</h3>
          {projects.map(([name, n]) => (
            <div key={name} className="day-bar">
              <span className="day-bar-name">{name}</span>
              <span className="day-bar-track"><span style={{ width: `${(n / most) * 100}%` }} /></span>
              <span className="day-bar-n">{tokens(n)}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
