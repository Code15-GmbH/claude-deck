import { useEffect, useMemo, useRef, useState } from 'react';
import { activity, board, CLEAR_MS, contextOf, gitBadges, needsYou, profileOf, stateOf, STATUS_LABEL, urgency, when as whenOf, where } from './lib.js';
import Network from './Network.jsx';
import Day from './Day.jsx';
import Wall from './Wall.jsx';

// ---------------------------------------------------------------------------
// URL options:  ?key=<viewToken>   required once (then remembered on this device)
//               &minimal=1         hide prompt/result text (wall screen with visitors)
//               &sound=1           chime when something finishes (kiosk; else use the button)
//               &still=1           no animations (very weak hardware)
//               &view=netz|tag     start in the network or day view (else the last one used on this device)
//               &view=wand         wall screen: one fixed screen, the server says what it shows (Stream Deck key, /api/wall)
//               &wall=liste|netz|tag|kameras  wall screen: always this view, whatever the server says
//               &clear=30          wall screen: minutes until a finished session without a question leaves it (0 = never)
//               &rotate=30         wall screen: change the view every 30 s (&views=board,netz,tag picks which)
//               &night=22-7        wall screen: dim between 22 and 7 o'clock unless something waits for you
//               &control=<token>   show Erlauben/Ablehnen on permission prompts (needs allowAnswers in the config)
// ---------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
};
if (params.get('key')) store.set('deck.key', params.get('key'));
const KEY = params.get('key') || store.get('deck.key') || '';
const MINIMAL = params.get('minimal') === '1';
const STILL = params.get('still') === '1'; // no motion (weak hardware, screenshots)

const VIEWS = ['board', 'netz', 'tag', 'wand'];
const VIEW = VIEWS.includes(params.get('view')) ? params.get('view') : VIEWS.includes(store.get('deck.view')) ? store.get('deck.view') : 'board';
const ROTATE = Math.max(0, Number(params.get('rotate')) || 0) * 1000;
const ROTATE_VIEWS = (params.get('views') || 'board,netz').split(',').filter((v) => VIEWS.includes(v));
const NIGHT = (params.get('night') || '').match(/^(\d{1,2})-(\d{1,2})$/)?.slice(1).map(Number) || null;
if (params.get('control')) store.set('deck.control', params.get('control'));
const CONTROL = params.get('control') || store.get('deck.control') || '';
const CLEAR = params.has('clear') ? Math.max(0, Number(params.get('clear')) || 0) * 60e3 : CLEAR_MS;
const WALL_PIN = ['liste', 'netz', 'tag', 'kameras'].includes(params.get('wall')) ? params.get('wall') : '';
const REMIND_MS = 5 * 60e3; // with sound on, an open permission or question chimes again this often

const FRESH_MS = 90e3; // strip glows this long after it finished
const COLD_MS = 30 * 60e3; // then dims after 30 min without reaction

const clock = (t) => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

// --- sound -------------------------------------------------------------------
let audio = null;
function chime(kind) {
  try {
    audio ||= new AudioContext();
    const notes = kind === 'waiting' ? [660, 520, 660] : [523, 784];
    notes.forEach((f, i) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = 'sine'; o.frequency.value = f;
      const t = audio.currentTime + i * 0.18;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
      o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.55);
    });
  } catch {}
}

// --- data --------------------------------------------------------------------
function useDeck() {
  const [snap, setSnap] = useState(null);
  const [status, setStatus] = useState('connecting'); // connecting | live | offline | denied
  const [lastSeen, setLastSeen] = useState(Date.now());
  useEffect(() => {
    if (!KEY) { setStatus('denied'); return; }
    let es, stopped = false, retry;
    const open = () => {
      es = new EventSource(`/api/stream?key=${encodeURIComponent(KEY)}`);
      es.addEventListener('state', (e) => { setSnap({ ...JSON.parse(e.data), receivedAt: Date.now() }); setStatus('live'); setLastSeen(Date.now()); });
      es.addEventListener('ping', () => { setLastSeen(Date.now()); setStatus('live'); });
      es.onerror = async () => {
        es.close();
        if (stopped) return;
        const r = await fetch(`/api/state?key=${encodeURIComponent(KEY)}`).catch(() => null);
        setStatus(r?.status === 401 ? 'denied' : 'offline');
        if (r?.status !== 401) retry = setTimeout(open, 3000);
      };
    };
    open();
    return () => { stopped = true; clearTimeout(retry); es?.close(); };
  }, []);
  return { snap, status, lastSeen };
}

// clears a strip from "Braucht dich" (acked = false puts it back); the board follows via the stream
const ack = (id, acked) => fetch(`/api/ack?key=${encodeURIComponent(KEY)}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, acked }),
}).catch(() => {});

// brings the session's terminal to the front on the Mac; resolves to whether that worked
const focus = (id) => fetch(`/api/focus?key=${encodeURIComponent(KEY)}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
}).then((r) => r.ok, () => false);

// answers a permission prompt in the session's terminal; resolves to whether that worked
const answer = (id, what) => fetch(`/api/answer?key=${encodeURIComponent(KEY)}&control=${encodeURIComponent(CONTROL)}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, answer: what }),
}).then((r) => r.ok, () => false);
// switches the wall screen to its next view (auto, list, net, day); every wall follows via the stream
const nextWall = () => fetch(`/api/wall?key=${encodeURIComponent(KEY)}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ next: true }),
}).catch(() => {});
// only a permission prompt whose tool call is known can be answered from here
const answerable = (s, on) => Boolean(on && CONTROL && s.status === 'waiting' && s.waitingKind === 'permission' && s.tool?.state === 'ask');

function Marks({ s }) {
  const c = contextOf(s);
  const marks = gitBadges(s).filter((m) => m.kind !== 'dirty' && m.kind !== 'ahead');
  if (c?.pct >= 80) marks.unshift({ kind: c.pct >= 90 ? 'fail' : 'pending', text: `Kontext ${c.pct} %` });
  if (!marks.length) return null;
  return <span className="marks">{marks.map((m) => <span key={m.text} className={`mark ${m.kind}`}>{m.text}</span>)}</span>;
}

function Answer({ s }) {
  const [note, setNote] = useState('');
  const send = (what) => async (e) => { e.stopPropagation(); setNote('…'); setNote((await answer(s.id, what)) ? '' : 'nicht möglich'); };
  return (
    <span className="answer" onClick={(e) => e.stopPropagation()}>
      <button className="allow" onClick={send('allow')}>Erlauben</button>
      <button className="deny" onClick={send('deny')}>Ablehnen</button>
      {note && <span className="answer-note">{note}</span>}
    </span>
  );
}

// tappable strip; a tap that ends a text selection does not count
const tap = (fn, title) => ({
  role: 'button', tabIndex: 0, title,
  onClick: () => { if (!String(getSelection())) fn(); },
  onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } },
});

function useNow(ms = 5000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

// --- UI ----------------------------------------------------------------------
function Strip({ s, now, compact, onAck, answers }) {
  const p = profileOf(s.profile);
  const since = s.attentionAt ? now - s.attentionAt : 0;
  const state = stateOf(s) === 'asks' ? 'asks' : s.status;
  // a finished strip cools down; an open permission or question gets louder instead
  const heat = s.status === 'done' || s.status === 'waiting' ? (since < FRESH_MS ? 'fresh' : since > COLD_MS && state === 'done' ? 'cold' : 'warm') : '';
  const doing = activity(s);
  const when = whenOf(s, now);
  const statusLabel = STATUS_LABEL[state];

  if (compact) {
    const back = s.ackedAt && (s.status === 'done' || s.status === 'waiting') ? tap(() => ack(s.id, false), 'Antippen: zurück nach „Braucht dich“') : null;
    return (
      <div className={`mini ${state} ${back ? 'tap' : ''}`} style={{ '--band': p.color }} {...back}>
        <span className="mini-band" />
        <span className="mini-proj">{s.project}</span>
        <span className="mini-title">{s.title || '—'}</span>
        <span className="mini-when">{statusLabel} · {when}</span>
      </div>
    );
  }
  return (
    <article className={`strip ${state} ${heat} u${urgency(s, now)} ${onAck ? 'tap' : ''}`} style={{ '--band': p.color }} {...(onAck ? tap(() => onAck(s.id, true), 'Antippen: erledigt, vom Board nehmen') : null)}>
      <div className="band"><span>{p.label}</span></div>
      <div className="body">
        <div className="row1">
          <span className="callsign">{s.project}</span>
          {s.branch && <span className="branch">{s.branch}</span>}
          <span className="title">{s.title || (MINIMAL ? '' : s.prompt) || 'ohne Titel'}</span>
        </div>
        {!MINIMAL && s.status === 'waiting' && (s.tool?.state === 'ask' ? <div className="line reason"><b>Will</b>{doing}{s.tool.detail && s.tool.detail !== s.tool.label ? ` · ${s.tool.detail}` : ''}</div> : s.waitingReason && <div className="line reason">{s.waitingReason}</div>)}
        {!MINIMAL && s.status === 'working' && doing && <div className="line doing"><b>Gerade</b>{doing}{!s.background && s.subagents?.length ? ` · ${s.subagents.length} Helfer` : ''}</div>}
        {!MINIMAL && s.prompt && <div className="line"><b>Auftrag</b>{s.prompt}</div>}
        {!MINIMAL && s.status === 'done' && s.lastMessage && <div className="line result"><b>Ergebnis</b>{s.lastMessage}</div>}
      </div>
      <div className="meta">
        <span className="status">{statusLabel}</span>
        <span className="when">{when}</span>
        <span className="where">{where(s)}</span>
        <Marks s={s} />
        {answerable(s, answers) && <Answer s={s} />}
      </div>
    </article>
  );
}

// `onToggle` makes the header tappable (collapses the bay); `onAck` makes each strip tappable (clears it).
function Bay({ title, hint, list, now, empty, onToggle, onAck, answers }) {
  return (
    <section className="bay">
      <header className={`bay-head ${onToggle ? 'tap' : ''}`} onClick={onToggle} title={onToggle ? 'Antippen zum Ausblenden' : undefined}><h2>{title}</h2><span className="count">{list.length}</span>{hint && <span className="hint">{hint}</span>}</header>
      <div className="bay-list">
        {list.length ? list.map((s) => <Strip key={`${s.id}-${s.status}`} s={s} now={now} onAck={onAck} answers={answers} />) : <div className="empty">{empty}</div>}
      </div>
    </section>
  );
}

export default function App() {
  const { snap, status, lastSeen } = useDeck();
  const now0 = useNow(5000);
  const offset = snap ? snap.now - snap.receivedAt : 0; // Mac clock vs. this device
  const now = now0 + offset;
  const [sound, setSound] = useState(params.get('sound') === '1' || store.get('deck.sound') === '1');
  const [flash, setFlash] = useState(null);
  const [leftHidden, setLeftHidden] = useState(store.get('deck.leftHidden') === '1'); // left bay collapsed for focus
  const [view, setView] = useState(VIEW);
  const prev = useRef(null);
  const chimed = useRef(0);
  const build = useRef(0);

  const sessions = snap?.sessions || [];
  const b = useMemo(() => board(sessions), [snap]);

  // detect new arrivals in the attention bay -> flash + chime + tab title
  useEffect(() => {
    if (!snap) return;
    const cur = new Map(sessions.map((s) => [s.id, `${s.status}:${s.attentionAt}`]));
    if (prev.current) {
      const arrived = sessions.filter((s) => needsYou(s) && prev.current.get(s.id) !== cur.get(s.id));
      if (arrived.length) {
        const kind = arrived.some((s) => s.status === 'waiting') ? 'waiting' : 'done';
        setFlash({ kind, at: Date.now(), label: arrived.map((s) => s.project).join(' · ') });
        if (sound) { chime(kind); chimed.current = Date.now(); }
      }
    }
    prev.current = cur;
  }, [snap]);
  // a new build of the dashboard: reload, so a wall screen nobody touches picks it up
  useEffect(() => {
    if (!snap?.build) return;
    if (build.current && build.current !== snap.build) location.reload();
    build.current = snap.build;
  }, [snap]);
  useEffect(() => { if (!flash) return; const t = setTimeout(() => setFlash(null), 4200); return () => clearTimeout(t); }, [flash]);
  useEffect(() => {
    const fresh = b.attention.filter((s) => now - s.attentionAt < COLD_MS).length;
    document.title = fresh ? `(${fresh}) Claude Deck` : 'Claude Deck';
  }, [b, now]);

  // an open permission or question that nobody answers chimes again
  useEffect(() => {
    if (!sound || Date.now() - chimed.current < REMIND_MS || !sessions.some((s) => urgency(s, now) > 0)) return;
    chimed.current = Date.now();
    chime('waiting');
  }, [now, sound]);
  // wall screen: walk through the views
  useEffect(() => {
    if (!ROTATE || ROTATE_VIEWS.length < 2 || VIEW === 'wand') return; // the wall switches by itself
    const t = setInterval(() => setView((v) => ROTATE_VIEWS[(ROTATE_VIEWS.indexOf(v) + 1) % ROTATE_VIEWS.length]), ROTATE);
    return () => clearInterval(t);
  }, []);
  const hourNow = new Date(now0).getHours();
  const night = Boolean(NIGHT) && (NIGHT[0] > NIGHT[1] ? hourNow >= NIGHT[0] || hourNow < NIGHT[1] : hourNow >= NIGHT[0] && hourNow < NIGHT[1])
    && !sessions.some((s) => needsYou(s) && (s.status === 'waiting' || s.asks));

  const toggleSound = () => { const v = !sound; setSound(v); store.set('deck.sound', v ? '1' : '0'); if (v) chime('done'); };
  const toggleLeft = () => { const v = !leftHidden; setLeftHidden(v); store.set('deck.leftHidden', v ? '1' : '0'); };
  const show = (v) => {
    setView(v); store.set('deck.view', v);
    const url = new URL(location.href); url.searchParams.set('view', v); history.replaceState(null, '', url);
  };
  const offline = status === 'offline' || (status === 'live' && Date.now() - lastSeen > 45e3);

  if (status === 'denied') {
    return (
      <main className="gate">
        <h1>Claude Deck</h1>
        <p>Kein oder falscher Schlüssel. Öffne die Adresse mit <code>?key=…</code> — auf dem Mac zeigt <code>npm run urls</code> die fertigen Links.</p>
      </main>
    );
  }

  return (
    <main className={`deck ${offline ? 'is-offline' : ''} ${STILL ? 'still' : ''} ${night ? 'night' : ''} ${view === 'wand' ? 'is-wall' : ''}`}>
      {view === 'wand' && (
        <Wall snap={WALL_PIN && snap ? { ...snap, wall: WALL_PIN } : snap} now={now} clock={clock(now0)} live={!offline && status === 'live'} connecting={status === 'connecting'} minimal={MINIMAL} apiKey={KEY} clearMs={CLEAR}
          onFocus={focus} onAnswer={answer} canAnswer={(s) => answerable(s, snap?.answers)} onNext={nextWall} />
      )}
      {view !== 'wand' && <header className="top">
        <div className="brand"><span className="logo" aria-hidden />CLAUDE DECK</div>
        <div className="stats">
          <span className="stat attn">{b.attention.length}<small>braucht dich</small></span>
          <span className="stat work">{b.working.length}<small>in Arbeit</small></span>
          {snap?.currentDesktop?.length > 0 && <span className="here">Mac ist auf {snap.currentDesktop.join(', ')}</span>}
        </div>
        <div className="right">
          <span className="views">
            <button className={view === 'board' ? 'on' : ''} onClick={() => show('board')}>Board</button>
            <button className={view === 'netz' ? 'on' : ''} onClick={() => show('netz')}>Netz</button>
            <button className={view === 'tag' ? 'on' : ''} onClick={() => show('tag')}>Tag</button>
            <button onClick={() => show('wand')}>Wand</button>
          </span>
          <button className={`sound ${sound ? 'on' : ''}`} onClick={toggleSound} title="Ton bei fertig/Freigabe">{sound ? 'Ton an' : 'Ton aus'}</button>
          <span className={`conn ${offline ? 'off' : status}`}>{offline ? 'keine Verbindung' : status === 'live' ? 'live' : 'verbinde…'}</span>
          <span className="clock">{clock(now0)}</span>
        </div>
      </header>}

      {offline && view !== 'wand' && <div className="offline-banner">Keine Verbindung zum Mac seit {clock(lastSeen)} — Anzeige ist eingefroren.</div>}

      {view === 'wand' ? null : view === 'tag' ? <Day apiKey={KEY} now={now} usage={snap?.usage} /> : view === 'netz' ? (
        <Network sessions={sessions} now={now} minimal={MINIMAL} onFocus={focus} onAnswer={answer} canAnswer={(s) => answerable(s, snap?.answers)} />
      ) : (
        <>
        <div className={`bays ${leftHidden ? 'left-hidden' : ''}`}>
          {leftHidden
            ? <button className="bay-rail" onClick={toggleLeft} title="Antippen zum Einblenden"><span className="count">{b.attention.length}</span><span className="label">Braucht dich</span></button>
            : <Bay title="Braucht dich" hint="neueste oben · Streifen antippen = erledigt" list={b.attention} now={now} empty="Nichts wartet auf dich." onToggle={toggleLeft} onAck={ack} answers={snap?.answers} />}
          <Bay title="In Arbeit" list={b.working} now={now} empty="Gerade arbeitet keine Session." />
        </div>

        {b.quiet.length > 0 && (
          <section className="quiet">
            <h3>Ruhig</h3>
            <div className="quiet-list">{b.quiet.map((s) => <Strip key={s.id} s={s} now={now} compact />)}</div>
          </section>
        )}
        </>
      )}

      {flash && <div key={flash.at} className={`flash ${flash.kind}`}><span>{flash.kind === 'waiting' ? 'Freigabe nötig' : 'Fertig'} · {flash.label}</span></div>}
    </main>
  );
}
