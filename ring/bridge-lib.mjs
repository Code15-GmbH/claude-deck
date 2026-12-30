// Logic of the Ring bridge (ring/bridge.mjs is the entry point), split out so it can be tested
// with fake cameras. A camera here is a RingCamera of ring-client-api.

export const describe = (cam) => ({ id: String(cam.id), name: cam.name || 'Kamera', doorbell: Boolean(cam.isDoorbot) });

/** Reports every ring of a doorbell and every start of motion: report({event: {camera, kind}}). */
export function watch(cameras, report) {
  for (const cam of cameras) {
    const id = String(cam.id);
    cam.onDoorbellPressed?.subscribe(() => report({ event: { camera: id, kind: 'ding' } }));
    cam.onMotionStarted?.subscribe(() => report({ event: { camera: id, kind: 'motion' } }));
  }
}

// Fragmented MP4 a browser plays while it arrives: the video is copied as Ring sends it (H.264),
// the sound is left out (a wall screen plays muted anyway).
export const MP4 = ['-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '300000', 'pipe:1'];

const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };

/**
 * HTTP handler of the bridge (bound to 127.0.0.1; the deck server passes requests on):
 *   GET /health          {ok, cameras}
 *   GET /snapshot/<id>   a still picture (JPEG)
 *   GET /stream/<id>     the live picture as fragmented MP4, until the client leaves or Ring ends the call
 */
export function createHandler({ cameras, log = console }) {
  const byId = () => new Map(cameras().map((c) => [String(c.id), c]));
  return async function handler(req, res) {
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/health') return json(res, 200, { ok: true, cameras: cameras().map(describe) });
    const m = p.match(/^\/(snapshot|stream)\/([\w-]+)$/);
    const cam = m && byId().get(m[2]);
    if (!cam) return json(res, 404, { error: 'unknown camera' });

    if (m[1] === 'snapshot') {
      try {
        const jpeg = await cam.getSnapshot();
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
        return res.end(jpeg);
      } catch (e) { return json(res, 502, { error: String(e?.message || e) }); }
    }

    let session = null, gone = false;
    req.on('close', () => { gone = true; session?.stop(); });
    try {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' });
      session = await cam.streamVideo({ audio: ['-an'], video: ['-vcodec', 'copy'], output: MP4, stdoutCallback: (chunk) => { if (!gone) res.write(chunk); } });
      if (gone) return session.stop(); // the viewer left while the call was set up
      session.onCallEnded.subscribe(() => res.end());
    } catch (e) {
      log.error(`stream ${cam.name}: ${e?.message || e}`);
      res.end();
    }
  };
}
