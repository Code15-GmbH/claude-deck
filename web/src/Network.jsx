import { useEffect, useMemo, useRef, useState } from 'react';
import { activity, contextOf, gitBadges, network, profileOf, stalled, STATUS_LABEL, subLabel, tokens, urgency, when, where, zoomAt } from './lib.js';

// Network view: hub -> projects -> sessions. The layout comes from lib.js (network());
// this file only measures the stage and draws it. Zoom: mouse wheel or pinch, drag to move.

function useSize(ref) {
  const [size, setSize] = useState(null);
  useEffect(() => {
    const el = ref.current;
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight, fs: parseFloat(getComputedStyle(el).fontSize) || 16 });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

function Detail({ s, state, now, minimal, onFocus, onAnswer, canAnswer, onClose }) {
  const [jump, setJump] = useState('');
  const doing = activity(s);
  const c = contextOf(s);
  const send = (what) => async () => { setJump('…'); setJump((await onAnswer(s.id, what)) ? '' : 'Antwort nicht möglich'); };
  const p = profileOf(s.profile);
  const focus = async () => { setJump('…'); setJump((await onFocus(s.id)) ? '' : 'Sprung nicht möglich'); };
  return (
    <aside className={`net-detail ${state}`} style={{ '--band': p.color }}>
      <header>
        <span className="callsign">{s.project}</span>
        {s.branch && <span className="branch">{s.branch}</span>}
        <button className="net-close" onClick={onClose} aria-label="Schließen">×</button>
      </header>
      <div className="net-detail-title">{s.title || 'ohne Titel'}</div>
      <div className="net-detail-meta">
        <span className="status">{STATUS_LABEL[state === 'asks' ? 'asks' : s.status]}</span>
        <span>{when(s, now)}</span>
        <span>{p.label}</span>
        <span>{where(s)}</span>
        <span>{s.turns} {s.turns === 1 ? 'Auftrag' : 'Aufträge'}</span>
        {c && <span className={c.pct >= 80 ? 'warn' : ''}>Kontext {tokens(c.tokens)}{c.pct !== null ? ` (${c.pct} %)` : ''}</span>}
      </div>
      {gitBadges(s).length > 0 && <div className="marks">{gitBadges(s).map((m) => <span key={m.text} className={`mark ${m.kind}`}>{m.text}</span>)}</div>}
      {!minimal && doing && <p className={s.status === 'waiting' ? 'reason' : ''}><b>{s.status === 'waiting' ? 'Will' : 'Gerade'}</b>{doing}{!s.background && s.tool?.detail && s.tool.detail !== s.tool.label ? <code className="net-cmd">{s.tool.detail}</code> : null}</p>}
      {s.subagents?.length > 0 && <p><b>Helfer</b>{s.subagents.map((a) => [a.type, minimal ? '' : a.description].filter(Boolean).join(': ') || 'Helfer').join(' · ')}</p>}
      {!minimal && s.status === 'waiting' && !doing && s.waitingReason && <p className="reason">{s.waitingReason}</p>}
      {!minimal && s.prompt && <p><b>Auftrag</b>{s.prompt}</p>}
      {!minimal && (s.status !== 'working' || s.background) && s.lastMessage && <p><b>{s.background ? 'Zwischenstand' : 'Ergebnis'}</b>{s.lastMessage}</p>}
      <footer>
        <button className="net-jump" onClick={focus}>Zum Terminal springen</button>
        {canAnswer(s) && <><button className="net-jump allow" onClick={send('allow')}>Erlauben</button><button className="net-jump deny" onClick={send('deny')}>Ablehnen</button></>}
        {jump && <span className="net-jump-note">{jump}</span>}
      </footer>
    </aside>
  );
}

const HOME = { k: 1, x: 0, y: 0 };
const WALL_LABELS = 9; // up to this many sessions every one gets a full label on the wall

// Wheel and pinch zoom towards the pointer, dragging moves the net. `moved` tells a drag from a click.
function useZoom(stage) {
  const [view, setView] = useState(HOME);
  const pointers = useRef(new Map());
  const travel = useRef(0);
  const local = (e) => { const r = stage.current.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

  useEffect(() => {
    const el = stage.current;
    const wheel = (e) => {
      if (e.target.closest('.net-detail')) return; // long texts in the panel scroll
      e.preventDefault();
      // a trackpad pinch arrives as ctrl+wheel with small steps
      setView((v) => zoomAt(v, local(e), Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015))));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [stage]);

  const release = (e) => pointers.current.delete(e.pointerId);
  const handlers = {
    onPointerDown: (e) => {
      if (e.button !== 0 || e.target.closest('.net-detail, .net-zoom')) return;
      if (pointers.current.size === 0) travel.current = 0;
      pointers.current.set(e.pointerId, local(e));
    },
    onPointerMove: (e) => {
      const before = pointers.current.get(e.pointerId);
      if (!before) return;
      const cur = local(e);
      pointers.current.set(e.pointerId, cur);
      travel.current += Math.abs(cur.x - before.x) + Math.abs(cur.y - before.y);
      if (pointers.current.size === 1) {
        setView((v) => ({ ...v, x: v.x + cur.x - before.x, y: v.y + cur.y - before.y }));
      } else {
        const other = [...pointers.current].find(([id]) => id !== e.pointerId)[1];
        const gap = (p) => Math.hypot(p.x - other.x, p.y - other.y) || 1;
        setView((v) => zoomAt(v, { x: (cur.x + other.x) / 2, y: (cur.y + other.y) / 2 }, gap(cur) / gap(before)));
      }
    },
    onPointerUp: release, onPointerCancel: release, onPointerLeave: release,
    // the click that ends a drag neither selects nor deselects
    onClickCapture: (e) => { if (travel.current > 6) { e.stopPropagation(); travel.current = 0; } },
  };
  const step = (factor) => setView((v) => zoomAt(v, { x: stage.current.clientWidth / 2, y: stage.current.clientHeight / 2 }, factor));
  return { view, handlers, step, reset: () => setView(HOME) };
}

// `wall`: drawn for the wall screen (larger labels, no zoom buttons); `numbers`: session id -> Stream Deck key number.
export default function Network({ sessions, now, minimal, onFocus, onAnswer, canAnswer, wall = false, numbers = null }) {
  const stage = useRef(null);
  const size = useSize(stage);
  const zoom = useZoom(stage);
  const [selected, setSelected] = useState(null);
  const net = useMemo(
    () => (size ? network(sessions, { width: size.width, height: size.height, em: size.fs, labelEm: wall ? 17.5 : 12 }) : null),
    [sessions, size, wall],
  );
  const current = selected && net?.agents.find((a) => a.id === selected);
  const projectAt = new Map((net?.projects || []).map((p) => [p.name, p]));
  // a full wall: idle sessions keep their key number and drop the label, so the busy ones stay readable
  const crowded = wall && (net?.agents.length || 0) > WALL_LABELS;

  return (
    <section className={`net ${wall ? 'net-wall' : ''}`} ref={stage} onClick={() => setSelected(null)} {...zoom.handlers}>
      {net && (
        <div className="net-world" style={{ transform: `translate(${zoom.view.x}px, ${zoom.view.y}px) scale(${zoom.view.k})` }}>
          <svg className="net-links" width={size.width} height={size.height} aria-hidden>
            {net.projects.map((p) => (
              <line key={p.name} className={`link trunk ${p.working ? 'working' : ''}`} x1={net.hub.x} y1={net.hub.y} x2={p.x} y2={p.y} />
            ))}
            {net.agents.map((a) => {
              const p = projectAt.get(a.project);
              return <line key={a.id} className={`link ${a.state} ${stalled(a.s, now) ? 'stalled' : ''}`} x1={p.x} y1={p.y} x2={a.x} y2={a.y} />;
            })}
            {net.agents.flatMap((a) => a.subs.map((b) => <line key={b.id} className="link sub" x1={a.x} y1={a.y} x2={b.x} y2={b.y} />))}
          </svg>

          <div className="net-hub" style={{ left: net.hub.x, top: net.hub.y }}>
            <b>{net.agents.filter((a) => a.state === 'working').length}</b>
            <small>von {net.agents.length} arbeiten</small>
          </div>

          {net.projects.map((p) => (
            <div key={p.name} className={`net-project ${p.state}`} style={{ left: p.x, top: p.y }}>
              <span className="net-project-name">{p.name}</span>
              <span className="net-project-count">{p.working ? `${p.working}/${p.count}` : p.count}</span>
            </div>
          ))}

          {net.agents.flatMap((a) => a.subs.map((b) => (
            <span key={b.id} className={`net-sub ${b.label}`} style={{ left: b.x, top: b.y }} title={[b.type, minimal ? '' : b.description].filter(Boolean).join(': ')}>
              <span className="net-sub-tag">{subLabel(b, minimal)}{b.more > 0 ? ` +${b.more}` : ''}</span>
            </span>
          )))}

          {net.agents.map(({ id, s, x, y, state, side }) => (
            <button
              key={id}
              className={`net-agent ${state} ${side} u${urgency(s, now)} ${stalled(s, now) ? 'stalled' : ''} ${selected === id ? 'selected' : ''} ${crowded && state === 'idle' ? 'compact' : ''}`}
              style={{ left: x, top: y, '--band': profileOf(s.profile).color }}
              onClick={(e) => { e.stopPropagation(); setSelected(selected === id ? null : id); }}
            >
              <span className="dot" />
              {!(crowded && state === 'idle' && !numbers?.get(id)) && <span className="tag">
                {numbers?.get(id) > 0 && <span className="tag-num">{numbers.get(id)}</span>}
                <span className="tag-text">
                  <span className="tag-title">{s.title || (minimal ? '' : s.prompt) || 'ohne Titel'}</span>
                  {/* the wall has room for two lines: what a working session is on, else how long */}
                  {(!wall || minimal || !activity(s) || state !== 'working') && <span className="tag-sub">{when(s, now)}</span>}
                  {!minimal && activity(s) && (!wall || state === 'working') && <span className="tag-act">{activity(s)}</span>}
                  {!wall && (contextOf(s)?.pct >= 80 || s.git?.pr) && (
                    <span className="marks">
                      {contextOf(s)?.pct >= 80 && <span className="mark pending">Kontext {contextOf(s).pct} %</span>}
                      {gitBadges(s).filter((m) => m.kind !== 'dirty' && m.kind !== 'ahead').map((m) => <span key={m.text} className={`mark ${m.kind}`}>{m.text}</span>)}
                    </span>
                  )}
                </span>
              </span>}
            </button>
          ))}
        </div>
      )}
      {net?.agents.length === 0 && <div className="net-empty">Keine offene Session.</div>}

      <div className="net-zoom" onClick={(e) => e.stopPropagation()}>
        <button onClick={() => zoom.step(1 / 1.3)} aria-label="Verkleinern">−</button>
        <button className="net-zoom-reset" onClick={zoom.reset} title="Zurück auf 100 %">{Math.round(zoom.view.k * 100)} %</button>
        <button onClick={() => zoom.step(1.3)} aria-label="Vergrößern">+</button>
      </div>

      <div className="net-legend">
        <span className="waiting">Freigabe</span><span className="asks">Frage</span><span className="working">Arbeitet</span><span className="done">Fertig</span><span className="idle">Bereit</span>
      </div>

      {current && (
        <div onClick={(e) => e.stopPropagation()}>
          <Detail key={current.id} s={current.s} state={current.state} now={now} minimal={minimal} onFocus={onFocus} onAnswer={onAnswer} canAnswer={canAnswer} onClose={() => setSelected(null)} />
        </div>
      )}
    </section>
  );
}
