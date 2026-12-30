#!/usr/bin/env node
// Ring bridge of Claude Deck: logs in to Ring with the token from `npm run ring:login`, tells
// the deck server which cameras there are and when the doorbell rings or something moves, and
// serves the live picture and stills to it (ring/bridge-lib.mjs).
//
//   node ring/bridge.mjs      start (waits for the token when there is none yet)
//
// It uses ring-client-api, an unofficial client of Ring's private interface: an update on Ring's
// side can break it. Token: ~/.claude-deck/ring.json (chmod 600). Ring replaces the token from
// time to time; the new one is written back at once, or the next start would be logged out.
// Port: "ringPort" in ~/.claude-deck/config.json (default 4778), bound to 127.0.0.1.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { RingApi } from 'ring-client-api';
import { createHandler, describe, watch } from './bridge-lib.mjs';

const DIR = process.env.CLAUDE_DECK_HOME || path.join(os.homedir(), '.claude-deck');
export const TOKEN = path.join(DIR, 'ring.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

const readToken = () => { try { return JSON.parse(fs.readFileSync(TOKEN, 'utf8')).refreshToken || ''; } catch { return ''; } };
export function saveToken(refreshToken, file = TOKEN) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file + '.tmp', JSON.stringify({ refreshToken }) + '\n', { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}
// launchd starts without Homebrew on the PATH
const ffmpegPath = () => ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find((f) => fs.existsSync(f)) || 'ffmpeg';

async function main() {
  let refreshToken = readToken();
  if (!refreshToken) log('no Ring login yet: run `npm run ring:login` in the claude-deck folder. Waiting …');
  while (!refreshToken) { await sleep(15e3); refreshToken = readToken(); }

  const cfg = JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8'));
  const report = async (body) => {
    try {
      await fetch(`http://127.0.0.1:${cfg.port || 4777}/api/ring`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.ingestToken}` },
        body: JSON.stringify(body), signal: AbortSignal.timeout(3000),
      });
    } catch {} // the deck server is not running: the next report tells it
  };

  const api = new RingApi({ refreshToken, ffmpegPath: ffmpegPath(), controlCenterDisplayName: 'Claude Deck' });
  api.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => { saveToken(newRefreshToken); log('Ring token renewed'); });

  const cameras = await api.getCameras();
  log(`cameras: ${cameras.map((c) => `${c.name}${c.isDoorbot ? ' (Klingel)' : ''}`).join(', ') || 'none'}`);
  watch(cameras, (body) => { log(`${body.event.kind}: ${cameras.find((c) => String(c.id) === body.event.camera)?.name}`); report(body); });
  const tell = () => report({ cameras: cameras.map(describe) });
  tell();
  setInterval(tell, 60e3); // a deck server that restarted learns the cameras again

  const port = Number(cfg.ringPort) || 4778;
  http.createServer(createHandler({ cameras: () => cameras, log: { error: (m) => log(m) } }))
    .listen(port, '127.0.0.1', () => log(`Ring bridge listening on 127.0.0.1:${port}`));
}

const isMain = () => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname); } catch { return false; } };
if (isMain()) main().catch((e) => { log(`failed: ${e?.message || e}`); setTimeout(() => process.exit(1), 30e3); }); // launchd restarts it; not in a tight loop
