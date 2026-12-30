import { useMemo } from 'react';
import { activity, ago, profileOf, projectOf, shortSpan, stalled, usageBars, wall as wallModel, wallLayout, wallSessions, WALL_LABEL, warnings } from './lib.js';
import Network from './Network.jsx';
import Day from './Day.jsx';

// Wall screen: one fixed screen for a monitor you read from a distance and do not touch.
// A bar that says at a glance whether something waits, then the list or the net, then a footer
// with what you would otherwise look up. The numbers are the Stream Deck keys. The server says
// which view is on (snap.wall, set by the Stream Deck key or POST /api/wall); "auto" shows the
// list while a permission or question is open and the net otherwise. The logic is in lib.js.

const CARDS = 3; // large cards that fit the left column
const ROWS = 7; // compact rows that fit the right column

const plural = (n, one, many) => (n === 1 ? one : many);

function Card({ s, n, now, minimal }) {
  const p = profileOf(s.profile);
  const state = s.status === 'waiting' ? 'waiting' : s.status === 'working' ? 'working' : 'asks';
  const doing = activity(s);
  const line = minimal ? '' : state === 'waiting' ? (s.tool?.state === 'ask' ? [doing, s.tool.detail !== s.tool.label && s.tool.detail].filter(Boolean).join(' · ') : s.waitingReason)
    : state === 'asks' ? s.question || s.lastMessage
    : [doing, s.subagents?.length ? `${s.subagents.length} Helfer` : ''].filter(Boolean).join(' · ');
  const since = state === 'working' ? now - (s.turnStartedAt || s.updatedAt) : now - (s.attentionAt || now);
  return (
    <article className={`wcard ${state} ${stalled(s, now) ? 'stalled' : ''}`}>
      <div className="wnum">{n || ''}</div>
      <div className="wcard-body">
        <div className="wcard-head">
          <span className="wname">{projectOf(s)}</span>
          {state !== 'working' && <span className="wchip">{state === 'waiting' ? 'FREIGABE' : 'FRAGE'}</span>}
          <span className="wprofile" style={{ color: p.color }}>{p.label}</span>
          <span className="wsince">{stalled(s, now) ? `still ${shortSpan(now - s.activityAt)}` : `${state === 'working' ? 'läuft' : 'seit'} ${shortSpan(since)}`}</span>
        </div>
        {line && <div className={`wline ${state === 'waiting' && s.tool?.state === 'ask' ? 'cmd' : ''}`}>{line}</div>}
        {!minimal && (s.prompt || s.title) && <div className="wsub">{s.prompt ? `Auftrag: ${s.prompt}` : s.title}</div>}
      </div>
    </article>
  );
}

function Row({ s, n, now, minimal, kind }) {
  const still = stalled(s, now);
  const text = kind === 'working' ? [activity(s), s.subagents?.length ? `${s.subagents.length} Helfer` : ''].filter(Boolean).join(' · ') : s.title || s.prompt;
  const when = kind === 'working' ? (still ? `still ${shortSpan(now - s.activityAt)}` : shortSpan(now - (s.turnStartedAt || s.updatedAt)))
    : kind === 'done' ? shortSpan(now - (s.attentionAt || now)) : ago(now - Math.max(s.updatedAt || 0, s.ackedAt || 0));
  return (
    <div className={`wrow ${kind} ${still ? 'stalled' : ''}`}>
      <span className="wnum">{n || ''}</span>
      <span className="wname">{projectOf(s)}</span>
      <span className="wtext">{minimal ? '' : text || '—'}</span>
      <span className="wwhen">{when}</span>
    </div>
  );
}

function List({ m, now, minimal }) {
  const calm = m.answers.length === 0;
  const main = calm ? m.working : m.answers;
  const side = [
    ...m.done.map((s) => ({ s, kind: 'done' })),
    ...(calm ? [] : m.working.map((s) => ({ s, kind: 'working' }))),
    ...m.quiet.map((s) => ({ s, kind: 'quiet' })),
  ];
  const shown = side.slice(0, ROWS);
  const heads = { done: 'Fertig', working: 'In Arbeit', quiet: 'Ruhig' };
  return (
    <div className="wlist">
      <section className="wmain">
        <h2 className={calm ? 'working' : ''}>{calm ? 'In Arbeit' : 'Braucht deine Antwort'}<small>Nummer = Taste auf dem Stream Deck</small></h2>
        {main.slice(0, CARDS).map((s) => <Card key={s.id} s={s} n={m.num.get(s.id)} now={now} minimal={minimal} />)}
        {main.length === 0 && <div className="wempty">Gerade arbeitet keine Session.</div>}
        {main.length > CARDS && <div className="wmore">und {main.length - CARDS} weitere: {main.slice(CARDS).map((s) => `${m.num.get(s.id) || ''} ${projectOf(s)}`.trim()).join(' · ')}</div>}
      </section>
      <section className="wside">
        {shown.map(({ s, kind }, i) => (
          <div key={s.id} className="wside-item">
            {(i === 0 || shown[i - 1].kind !== kind) && <h2 className={kind}>{heads[kind]}{kind === 'done' && <small>räumt sich nach 30 min selbst ab</small>}</h2>}
            <Row s={s} n={m.num.get(s.id)} now={now} minimal={minimal} kind={kind} />
          </div>
        ))}
        {side.length > ROWS && <div className="wmore">und {side.length - ROWS} weitere</div>}
        {side.length === 0 && <div className="wempty">Sonst ist nichts offen.</div>}
      </section>
    </div>
  );
}

export default function Wall({ snap, now, clock, live, minimal, apiKey, clearMs, onFocus, onAnswer, canAnswer, onNext }) {
  const sessions = useMemo(() => wallSessions(snap?.sessions || [], now, clearMs), [snap, now, clearMs]);
  const m = useMemo(() => wallModel(sessions, snap?.order, now), [sessions, snap, now]);
  const view = WALL_LABEL[snap?.wall] ? snap.wall : 'auto';
  const layout = wallLayout(view, m);
  const bars = usageBars(snap?.usage);
  const warn = warnings(sessions, now).slice(0, 3);

  return (
    <div className="wall">
      <header className={`wbar ${m.level}`}>
        {m.level === 'calm' ? <span className="wbar-calm">NICHTS WARTET AUF DICH</span> : (
          <>
            {m.permissions > 0 && <span className="wbar-big"><b>{m.permissions}</b>{plural(m.permissions, 'FREIGABE', 'FREIGABEN')}</span>}
            {m.questions > 0 && <span className="wbar-big"><b>{m.questions}</b>{plural(m.questions, 'FRAGE', 'FRAGEN')}</span>}
          </>
        )}
        <span className="wbar-small done"><b>{m.done.length}</b>fertig</span>
        <span className="wbar-small working"><b>{m.working.length}</b>in Arbeit</span>
        <span className="wbar-right">
          <span className="wclock">{clock}</span>
          <span className="wbar-note">{m.level !== 'calm' ? `älteste wartet seit ${shortSpan(m.oldest)}` : m.lastDone ? `zuletzt fertig ${ago(now - m.lastDone)}` : ''}</span>
        </span>
      </header>

      {layout === 'tag' ? <div className="wstage"><Day apiKey={apiKey} now={now} usage={snap?.usage} /></div>
        : layout === 'netz' ? <div className="wstage"><Network sessions={sessions} now={now} minimal={minimal} onFocus={onFocus} onAnswer={onAnswer} canAnswer={canAnswer} wall numbers={m.num} /></div>
        : <List m={m} now={now} minimal={minimal} />}

      <footer className="wfoot">
        {bars.length > 0 && <span className="wfoot-head">TOKENS 5 H</span>}
        {bars.map((b) => (
          <span key={b.name} className="wusage">
            <span className="wusage-top"><span style={{ color: b.color }}>{b.label}</span><b>{b.text}</b></span>
            <span className="wusage-track"><span style={{ width: `${b.pct}%`, background: b.color }} /></span>
          </span>
        ))}
        {bars.length > 0 && <span className="wfoot-rule" />}
        {warn.length ? warn.map((w) => <span key={w.text} className={`wwarn ${w.kind}`}>{w.text}</span>) : <span className="wfoot-dim">keine Warnungen</span>}
        <span className="wfoot-dim wfoot-push">{m.quiet.length} ruhig</span>
        <button className="wview" onClick={onNext} title="Antippen: nächste Ansicht">Ansicht: {WALL_LABEL[layout]}{view === 'auto' ? ' · Automatik' : ' · fest'}</button>
        <span className={`wlive ${live ? '' : 'off'}`}>{live ? 'live' : 'keine Verbindung'}</span>
      </footer>
    </div>
  );
}
