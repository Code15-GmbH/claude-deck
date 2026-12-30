// Ring cameras on the wall. Pure, so the server and the tests share it.
// The bridge (ring/bridge.mjs) reports the cameras it found and every ring of the doorbell or
// motion; the server keeps the newest of them as `alert`, and the wall opens the live picture.
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// how long the wall shows the live picture after an event (web/src/lib.js has the same numbers)
export const ALERT_MS = { ding: 90e3, motion: 45e3 };

export const newRing = () => ({ cameras: [], alert: null });

/** Applies a report of the bridge ({cameras} and/or {event: {camera, kind}}). Returns true when something changed. */
export function applyRing(ring, body, now = Date.now()) {
  let changed = false;
  if (Array.isArray(body?.cameras)) {
    const cameras = body.cameras.filter((c) => c && c.id).slice(0, 8)
      .map((c) => ({ id: String(c.id), name: clip(c.name, 40) || 'Kamera', doorbell: Boolean(c.doorbell) }));
    if (JSON.stringify(cameras) !== JSON.stringify(ring.cameras)) { ring.cameras = cameras; changed = true; }
  }
  const e = body?.event;
  if (e && ALERT_MS[e.kind] && e.camera) {
    // motion elsewhere does not push a ringing doorbell off the screen
    const ringing = ring.alert?.kind === 'ding' && now - ring.alert.at < ALERT_MS.ding;
    if (!(e.kind === 'motion' && ringing)) { ring.alert = { camera: String(e.camera), kind: e.kind, at: now }; changed = true; }
  }
  return changed;
}
