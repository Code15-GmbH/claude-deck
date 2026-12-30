import { useMemo, useState } from 'react';
import { activity, ago, profileOf, projectOf, ringAlert, shortSpan, stalled, usageBars, wall as wallModel, wallLayout, wallSessions, WALL_LABEL, warnings } from './lib.js';
import { Cameras, RingOverlay } from './Ring.jsx';
import Network from './Network.jsx';
import Day from './Day.jsx';

// Wall screen: one fixed screen for a monitor you read from a distance and do not touch.
// A slim bar that says at a glance whether something waits, then three lanes or the net, then a footer
// with what you would otherwise look up. The numbers are the Stream Deck keys. The server says
// which view is on (snap.wall, set by the Stream Deck key or POST /api/wall); "auto" shows the
// list while a permission or question is open and the net otherwise. The logic is in lib.js.

const TALL = 4; // rows with the task that fit a lane
const SHORT = 7; // one-line rows that fit the last lane

const plural = (n, one, many) => (n === 1 ? one : many);

// One session in a lane. `tall` rows also say what the task was.
function Row({ s, n, now, minimal, kind, tall }) {
  const p = profileOf(s.profile);
  const still = stalled(s, now);
  const doing = activity(s);
  const cmd = kind === 'waiting' && s.tool?.state === 'ask';
  const line = minimal ? '' : kind === 'waiting' ? (cmd ? s.tool.detail || doing : s.waitingReason)
    : kind === 'asks' ? s.question || s.lastMessage
    : kind === 'working' ? [doing, !s.background && s.subagents?.length ? `${s.subagents.length} Helfer` : ''].filter(Boolean).join(' · ')
    : s.title || s.prompt;
  const when = kind === 'waiting' || kind === 'asks' ? `seit ${shortSpan(now - (s.attentionAt || now))}`
    : kind === 'working' ? (still ? `still ${shortSpan(now - s.activityAt)}` : shortSpan(now - (s.turnStartedAt || s.updatedAt)))
    : ago(now - (s.status === 'done' ? s.attentionAt || now : Math.max(s.updatedAt || 0, s.ackedAt || 0))); // a finished turn: since it finished
  return (
    <article className={`wrow ${kind} ${tall ? 'tall' : ''} ${still ? 'stalled' : ''} ${s.cleared ? 'cleared' : ''}`}>
      <span className="wnum">{n || ''}</span>
      <div className="wrow-body">
        <div className="wrow-head">
          <span className="wname">{projectOf(s)}</span>
          <span className="wprofile" style={{ color: p.color }}>{p.label}</span>
          <span className="wwhen">{when}</span>
        </div>
        <div className={`wline ${cmd ? 'cmd' : ''}`}>{line || (minimal ? '' : '—')}</div>
        {tall && !minimal && s.prompt && <div className="wsub">Auftrag: {s.prompt}</div>}
      </div>
    </article>
  );
}

function Lane({ title, hint, kind, items, cap, empty, m, now, minimal, tall }) {
  return (
    <section className={`wlane ${kind}`}>
      <h2>{title}<small>{hint}</small></h2>
      {items.slice(0, cap).map(({ s, kind: k }) => <Row key={s.id} s={s} n={m.num.get(s.id)} now={now} minimal={minimal} kind={k} tall={tall} />)}
      {items.length === 0 && <div className="wempty">{empty}</div>}
      {items.length > cap && <div className="wmore">und {items.length - cap} weitere: {items.slice(cap).map(({ s }) => `${m.num.get(s.id) || ''} ${projectOf(s)}`.trim()).join(' · ')}</div>}
    </section>
  );
}

// Three lanes: what needs you, what is working, what finished or is quiet.
function List({ m, now, minimal }) {
  const as = (list, kind) => list.map((s) => ({ s, kind: kind || (s.status === 'waiting' ? 'waiting' : 'asks') }));
  const shared = { m, now, minimal };
  return (
    <div className="wlist">
      <Lane title="Braucht dich" hint={m.answers.length} kind="attn" items={as(m.answers)} cap={TALL} empty="Nichts wartet auf dich." tall {...shared} />
      <Lane title="In Arbeit" hint={m.working.length} kind="working" items={as(m.working, 'working')} cap={TALL} empty="Gerade arbeitet keine Session." tall {...shared} />
      <Lane title="Fertig und ruhig" hint={`${m.done.length} fertig · ${m.quiet.length} ruhig`} kind="done" items={[...as(m.done, 'done'), ...as(m.quiet, 'quiet')]} cap={SHORT} empty="Nichts fertig oder ruhig." {...shared} />
    </div>
  );
}

// `live`: the stream delivers; without it the bar says so, because the screen is frozen or still empty.
export default function Wall({ snap, now, clock, live, connecting, minimal, apiKey, clearMs, onFocus, onAnswer, canAnswer, onNext }) {
  const sessions = useMemo(() => wallSessions(snap?.sessions || [], now, clearMs), [snap, now, clearMs]);
  const m = useMemo(() => wallModel(sessions, snap?.order, now), [sessions, snap, now]);
  const view = WALL_LABEL[snap?.wall] ? snap.wall : 'auto';
  const layout = wallLayout(view, m);
  const bars = usageBars(snap?.usage);
  const warn = warnings(sessions, now).slice(0, 3);
  // the doorbell rang or something moved: the camera opens over whatever the wall shows
  const alert = ringAlert(snap?.ring, now);
  const [closed, setClosed] = useState(0); // the alert that was tapped away

  return (
    <div className="wall">
      <header className={`wbar ${m.level}`}>
        <span className="wbar-head">{!live ? (connecting ? 'VERBINDE MIT DEM MAC …' : 'KEINE VERBINDUNG ZUM MAC') : m.level === 'calm' ? 'NICHTS WARTET AUF DICH' : [
          m.permissions && `${m.permissions} ${plural(m.permissions, 'FREIGABE', 'FREIGABEN')}`,
          m.questions && `${m.questions} ${plural(m.questions, 'FRAGE', 'FRAGEN')}`,
        ].filter(Boolean).join(' · ')}</span>
        <span className="wbar-rule" />
        <span className="wbar-small working"><b>{m.working.length}</b>in Arbeit</span>
        <span className="wbar-small done"><b>{m.done.length}</b>fertig</span>
        <span className="wbar-note">{m.level !== 'calm' ? `älteste wartet seit ${shortSpan(m.oldest)}` : m.lastDone ? `zuletzt fertig ${ago(now - m.lastDone)}` : ''}</span>
        <span className="wclock">{clock}</span>
      </header>

      {layout === 'kameras' ? <div className="wstage"><Cameras ring={snap?.ring} apiKey={apiKey} /></div>
        : layout === 'tag' ? <div className="wstage"><Day apiKey={apiKey} now={now} usage={snap?.usage} /></div>
        : layout === 'netz' ? <div className="wstage"><Network sessions={sessions} now={now} minimal={minimal} onFocus={onFocus} onAnswer={onAnswer} canAnswer={canAnswer} wall numbers={m.num} /></div>
        : <List m={m} now={now} minimal={minimal} />}

      {alert && layout !== 'kameras' && closed !== alert.at && <RingOverlay alert={alert} apiKey={apiKey} onClose={() => setClosed(alert.at)} />}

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
        <span className={`wlive ${live ? '' : 'off'}`}>{live ? 'live' : connecting ? 'verbinde …' : 'keine Verbindung'}</span>
      </footer>
    </div>
  );
}
