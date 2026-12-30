import { useEffect, useRef, useState } from 'react';

// Ring cameras on the wall: the live picture comes from the deck server (/api/ring/stream/<id>),
// which passes it on from the Ring bridge on the Mac. Ring ends a live call after some minutes;
// the picture then starts again by itself.

const RETRY_MS = 3000;

export function Camera({ id, name, apiKey }) {
  const [round, setRound] = useState(0);
  const timer = useRef(null);
  const again = () => { clearTimeout(timer.current); timer.current = setTimeout(() => setRound((n) => n + 1), RETRY_MS); };
  useEffect(() => () => clearTimeout(timer.current), []);
  const q = `?key=${encodeURIComponent(apiKey)}&n=${round}`;
  return (
    <figure className="cam">
      {/* muted: a browser only starts a video by itself without sound */}
      <video key={round} src={`/api/ring/stream/${id}${q}`} poster={`/api/ring/snapshot/${id}${q}`} autoPlay muted playsInline onEnded={again} onError={again} />
      <figcaption>{name}</figcaption>
    </figure>
  );
}

/** The camera view of the wall: every camera live, side by side. */
export function Cameras({ ring, apiKey }) {
  const cameras = ring?.cameras || [];
  if (!cameras.length) return <div className="cams-empty">Keine Kamera verbunden. Läuft die Ring-Brücke? (npm run ring:login)</div>;
  return <div className="cams">{cameras.map((c) => <Camera key={c.id} id={c.id} name={c.name} apiKey={apiKey} />)}</div>;
}

/** Opens by itself: large when the doorbell rang, in a corner when something moved. A tap closes it. */
export function RingOverlay({ alert, apiKey, onClose }) {
  return (
    <div className={`ring-alert ${alert.kind}`} onClick={onClose}>
      <header><b>{alert.kind === 'ding' ? 'ES KLINGELT' : 'BEWEGUNG'}</b><span>{alert.name}</span><small>{Math.ceil(alert.left / 1000)} s</small></header>
      <Camera key={alert.at} id={alert.camera} name="" apiKey={apiKey} />
    </div>
  );
}
