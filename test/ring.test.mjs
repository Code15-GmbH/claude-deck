import assert from 'node:assert/strict';
import http from 'node:http';
import { test, vi } from 'vitest';
import { ALERT_MS, applyRing, newRing } from '../server/ring.mjs';
import { createHandler, describe, MP4, watch } from '../ring/bridge-lib.mjs';
import { RING_MS, ringAlert } from '../web/src/lib.js';

test('applyRing keeps the cameras and the newest event', () => {
  const ring = newRing();
  assert.equal(applyRing(ring, null), false);
  assert.equal(applyRing(ring, { cameras: [{ id: 1, name: '  Torfahrt  ' }, null, { name: 'no id' }, { id: 2, doorbell: 1 }] }), true);
  assert.deepEqual(ring.cameras, [{ id: '1', name: 'Torfahrt', doorbell: false }, { id: '2', name: 'Kamera', doorbell: true }]);
  assert.equal(applyRing(ring, { cameras: [{ id: 1, name: 'Torfahrt' }, { id: 2, doorbell: true }] }), false);

  assert.equal(applyRing(ring, { event: { camera: 1, kind: 'motion' } }, 1000), true);
  assert.deepEqual(ring.alert, { camera: '1', kind: 'motion', at: 1000 });
  assert.equal(applyRing(ring, { event: { camera: 1, kind: 'nonsense' } }, 2000), false);
  assert.equal(applyRing(ring, { event: { kind: 'ding' } }, 2000), false);
  applyRing(ring, { event: { camera: 2, kind: 'ding' } }, 3000);
  // motion does not push a ringing doorbell away, a second ring and later motion do
  assert.equal(applyRing(ring, { event: { camera: 1, kind: 'motion' } }, 4000), false);
  assert.equal(ring.alert.kind, 'ding');
  assert.equal(applyRing(ring, { event: { camera: 2, kind: 'ding' } }, 5000), true);
  assert.equal(applyRing(ring, { event: { camera: 1, kind: 'motion' } }, 5000 + ALERT_MS.ding), true);
  assert.equal(ring.alert.kind, 'motion');
});

test('ringAlert: the wall shows an event for a while', () => {
  assert.deepEqual(RING_MS, ALERT_MS);
  const ring = { cameras: [{ id: '2', name: 'Klingel' }], alert: { camera: '2', kind: 'ding', at: 1000 } };
  assert.deepEqual(ringAlert(ring, 11_000), { camera: '2', kind: 'ding', at: 1000, left: 80_000, name: 'Klingel' });
  assert.equal(ringAlert(ring, 1000 + RING_MS.ding), null);
  assert.equal(ringAlert({ alert: { camera: '9', kind: 'motion', at: 0 } }, 1).name, 'Kamera');
  assert.equal(ringAlert({ alert: { camera: '9', kind: 'odd', at: 0 } }, 1), null);
  assert.equal(ringAlert(null, 1), null);
  assert.equal(ringAlert({ cameras: [], alert: null }, 1), null);
});

const subject = () => { const fns = []; return { subscribe: (fn) => fns.push(fn), next: (v) => fns.forEach((fn) => fn(v)) }; };

test('watch reports the doorbell and the start of motion', () => {
  const bell = { id: 2, name: 'Klingel', isDoorbot: true, onDoorbellPressed: subject(), onMotionStarted: subject() };
  const plain = { id: 3 }; // a device without these events
  assert.deepEqual(describe(bell), { id: '2', name: 'Klingel', doorbell: true });
  assert.deepEqual(describe(plain), { id: '3', name: 'Kamera', doorbell: false });
  const report = vi.fn();
  watch([bell, plain], report);
  bell.onDoorbellPressed.next();
  bell.onMotionStarted.next();
  assert.deepEqual(report.mock.calls.map(([b]) => b.event), [{ camera: '2', kind: 'ding' }, { camera: '2', kind: 'motion' }]);
});

async function withBridge(cameras, run) {
  const log = { error: vi.fn() };
  const server = http.createServer(createHandler({ cameras: () => cameras, log }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { await run(`http://127.0.0.1:${server.address().port}`, log); } finally { server.closeAllConnections(); await new Promise((r) => server.close(r)); }
}

test('the bridge serves stills and the live picture', async () => {
  const ended = subject();
  const session = { stop: vi.fn(), onCallEnded: ended };
  const cam = {
    id: 7, name: 'Torfahrt',
    getSnapshot: vi.fn(async () => Buffer.from('JPEG')),
    streamVideo: vi.fn(async (o) => { o.stdoutCallback(Buffer.from('ftyp')); setTimeout(() => { o.stdoutCallback(Buffer.from('moof')); ended.next(); }, 10); return session; }),
  };
  await withBridge([cam], async (base, log) => {
    assert.deepEqual(await (await fetch(`${base}/health`)).json(), { ok: true, cameras: [{ id: '7', name: 'Torfahrt', doorbell: false }] });
    assert.equal((await fetch(`${base}/stream/8`)).status, 404);
    assert.equal((await fetch(`${base}/nonsense`)).status, 404);
    let res = await fetch(`${base}/snapshot/7`);
    assert.deepEqual([res.headers.get('content-type'), await res.text()], ['image/jpeg', 'JPEG']);
    res = await fetch(`${base}/stream/7`);
    assert.deepEqual([res.headers.get('content-type'), await res.text()], ['video/mp4', 'ftypmoof']); // until Ring ends the call
    const opts = cam.streamVideo.mock.calls[0][0];
    assert.deepEqual([opts.audio, opts.video, opts.output], [['-an'], ['-vcodec', 'copy'], MP4]);

    cam.getSnapshot = vi.fn(async () => { throw new Error('asleep'); });
    res = await fetch(`${base}/snapshot/7`);
    assert.deepEqual([res.status, await res.json()], [502, { error: 'asleep' }]);
    cam.streamVideo = vi.fn(async () => { throw new Error('no call'); });
    assert.equal(await (await fetch(`${base}/stream/7`)).text(), '');
    assert.match(log.error.mock.calls[0][0], /Torfahrt: no call/);
  });
});

test('the bridge ends the call when the viewer leaves', async () => {
  const session = { stop: vi.fn(), onCallEnded: subject() };
  let write;
  const cam = { id: 7, name: 'x', streamVideo: vi.fn(async (o) => { write = o.stdoutCallback; o.stdoutCallback(Buffer.from('ftyp')); return session; }) };
  await withBridge([cam], async (base) => {
    const ac = new AbortController();
    const res = await fetch(`${base}/stream/7`, { signal: ac.signal });
    await res.body.getReader().read();
    ac.abort();
    await vi.waitFor(() => assert.equal(session.stop.mock.calls.length, 1));
    write(Buffer.from('late')); // ffmpeg still had something: dropped
  });
});
