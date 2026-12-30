#!/usr/bin/env node
// Claude Deck server — runs on the Mac, zero dependencies.
//
//   POST /api/event    hook events           (Authorization: Bearer <ingestToken>)
//   GET  /api/state    current board as JSON (?key=<viewToken>)
//   GET  /api/stream   Server-Sent Events    (?key=<viewToken>)
//   POST /api/ack      clear a strip from "Braucht dich" / put it back (?key=<viewToken>, {id, acked})
//   POST /api/focus    bring a session's terminal to the front (?key=<viewToken>, {id}) — used by the Stream Deck plugin
//   GET  /api/history  state changes since ?from=<ms> for the day view (?key=<viewToken>)
//   POST /api/answer   answer a permission prompt (?key=<viewToken>&control=<controlToken>, {id, answer: allow|deny});
//                      only with "allowAnswers": true in the config
//   POST /api/wall     set what the wall screen shows (?key=<viewToken>, {view: auto|liste|netz|tag} or {next: true})
//   POST /api/ring     the Ring bridge reports cameras, doorbell and motion (Authorization: Bearer <ingestToken>)
//   GET  /api/ring/stream/<id>, /api/ring/snapshot/<id>   live picture and still of a camera, passed on
//                      from the bridge on 127.0.0.1 (?key=<viewToken>)
//   GET  /api/health   {ok:true}
//   GET  /*            the React dashboard (web/dist)
//
//   node server/server.mjs            start
//   node server/server.mjs --urls     print the dashboard URLs (with key) and exit
//
// createDeck() holds state and the HTTP handler without listening, so tests can drive it.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadOrCreateConfig, lanAddresses, STATE, HISTORY, DIR } from './config.mjs';
import { applyEvent, acknowledge, displayState, prune, settle } from './store.mjs';
import { createTranscripts, createSubagents } from './transcript.mjs';
import { profileRoots, scanUsage } from './usage.mjs';
import { makeGitState } from './git.mjs';
import { createHistory } from './history.mjs';
import { locateAll, ensureHelper } from './locate.mjs';
import { answerSession, focusSession } from './focus.mjs';
import { requestedWall, WALL_VIEWS } from './wall.mjs';
import { applyRing, newRing } from './ring.mjs';
import { visibleSessions } from '../plugin/src/model.js';
import os from 'node:os';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DIST = path.join(HERE, '..', 'web', 'dist');

export function urls(cfg, port, { exec = execFileSync, lan = lanAddresses } = {}) {
  let name = '';
  try { name = exec('scutil', ['--get', 'LocalHostName'], { timeout: 1000 }).toString().trim(); } catch {}
  const host = (name || os.hostname().split('.')[0]) + '.local'; // Bonjour name, works in the LAN
  return [`http://localhost:${port}/?key=${cfg.viewToken}`, `http://${host}:${port}/?key=${cfg.viewToken}`,
    ...lan().map((ip) => `http://${ip}:${port}/?key=${cfg.viewToken}`)];
}

// --- enrichment helpers -----------------------------------------------------
function cachedGit(args, pick, { exec = execFile, ttl = 60e3 } = {}) {
  const cache = new Map();
  return (cwd) => new Promise((resolve) => {
    const hit = cache.get(cwd);
    if (hit && Date.now() - hit.at < ttl) return resolve(hit.value);
    exec('git', ['-C', cwd, ...args], { timeout: 1500 }, (err, out) => {
      const value = err ? '' : pick(String(out).trim());
      cache.set(cwd, { at: Date.now(), value });
      resolve(value);
    });
  });
}
export const makeGitBranch = (opts) => cachedGit(['branch', '--show-current'], (out) => out, opts);
// Name of the repository a folder belongs to. Worktrees and subfolders answer with the main
// checkout, so the network view can hang all their sessions on one project node.
export const makeGitRepo = (opts) => cachedGit(['rev-parse', '--path-format=absolute', '--git-common-dir'],
  (out) => (path.basename(out) === '.git' ? path.basename(path.dirname(out)) : ''), opts);

// Dialogs that look like a permission prompt but offer other choices: never answered from the deck.
export const NOT_ANSWERABLE = new Set(['AskUserQuestion', 'ExitPlanMode']);

/** Why a session's prompt cannot be answered from the deck, '' when it can. */
export function answerBlock(s) {
  if (!s) return 'unknown-session';
  if (s.status !== 'waiting' || s.waitingKind !== 'permission') return 'not-a-permission-prompt';
  if (s.tool?.state !== 'ask' || NOT_ANSWERABLE.has(s.tool.name)) return 'no-pending-tool';
  return '';
}

export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// --- http helpers -------------------------------------------------------------
export const safeEqual = (a, b) => {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
export const viewKey = (req, url) => url.searchParams.get('key') || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
export const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2' };

export function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * State, enrichment and the HTTP server (not listening yet).
 * Every outside dependency can be swapped for tests.
 */
export function createDeck({
  cfg,
  statePath = STATE,
  dir = DIR,
  dist = DIST,
  locate = locateAll,
  historyPath = HISTORY,
  focus = focusSession,
  answer = answerSession,
  gitBranch = makeGitBranch(),
  gitRepo = makeGitRepo(),
  gitState = makeGitState(),
  transcripts = createTranscripts(),
  subagentsOf = createSubagents(),
  roots = profileRoots(),
  isAlive = alive,
  saveDelay = 500,
  refreshDelay = 150,
  log = console,
} = {}) {
  // --- state -----------------------------------------------------------------
  let sessions = {};
  let wall = 'auto'; // what the wall screen shows, see wall.mjs
  const ring = newRing(); // Ring cameras and the newest doorbell or motion, see ring.mjs; not saved
  try {
    const saved = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    sessions = saved.sessions || {};
    if (WALL_VIEWS.includes(saved.wall)) wall = saved.wall;
  } catch {}
  let currentDesktop = [];
  let usage = { profiles: {}, projects: {} };
  let version = 0;
  const history = createHistory({ file: historyPath, log });
  let saveTimer = null;
  function saveNow() {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(statePath + '.tmp', JSON.stringify({ sessions, wall }), { mode: 0o600 });
      fs.renameSync(statePath + '.tmp', statePath);
    } catch (e) { log.error('save failed:', e.message); }
  }
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, saveDelay);
  }
  // changes with every build of the dashboard, so an open wall screen can reload itself
  const build = () => { try { return Math.round(fs.statSync(path.join(dist, 'index.html')).mtimeMs); } catch { return 0; } };
  const snapshot = () => {
    const list = Object.values(sessions);
    return {
      version, now: Date.now(), currentDesktop, usage, answers: Boolean(cfg.allowAnswers), wall, ring, build: build(),
      // session ids in the order of the Stream Deck keys: the wall numbers its sessions by it
      order: visibleSessions(list).map((e) => e.session.id),
      sessions: list,
    };
  };

  const clients = new Set();
  function changed() {
    version += 1;
    for (const s of Object.values(sessions)) history.record(s, displayState(s));
    save();
    const data = `event: state\ndata: ${JSON.stringify(snapshot())}\n\n`;
    for (const res of clients) res.write(data);
  }

  // --- enrichment: location, git branch, liveness -----------------------------
  let refreshing = false;
  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    try {
      let dirty = prune(sessions);
      const live = Object.values(sessions).filter((s) => s.status !== 'ended');
      for (const s of live) {
        // claude process gone without SessionEnd (terminal closed, crash) -> ended
        if (s.pid && !isAlive(s.pid)) { s.status = 'ended'; s.endedAt = Date.now(); dirty = true; continue; }
        // permission granted/denied -> transcript moves on -> back to "working"
        if (s.status === 'waiting' && s.transcript) {
          try { if (fs.statSync(s.transcript).mtimeMs > s.attentionAt + 1500) { s.status = 'working'; s.waitingReason = ''; dirty = true; } } catch {}
        }
        const branch = s.cwd ? await gitBranch(s.cwd) : '';
        if (branch !== s.branch) { s.branch = branch; dirty = true; }
        const repo = s.cwd ? await gitRepo(s.cwd) : '';
        if (repo !== (s.repo || '')) { s.repo = repo; dirty = true; }
        // what the hooks do not say: tool, context size, question, interrupt, subagents, checkout
        const t = s.transcript ? await transcripts.read(s.transcript) : null;
        const facts = {};
        // the checkout is looked up beside the refresh: asking GitHub for a pull request takes a second
        if (s.cwd) gitState(s.cwd, branch).then((git) => {
          if (sessions[s.id] === s && JSON.stringify(git) !== JSON.stringify(s.git ?? null)) { s.git = git; changed(); }
        }, () => {});
        if (t) {
          const sub = await subagentsOf(s.transcript);
          Object.assign(facts, { activityAt: Math.max(t.activityAt, sub.activityAt), context: t.context, model: t.model, tool: t.tool, subagents: sub.list });
          if (s.status === 'done') { facts.asks = t.asks; facts.question = t.question || ''; }
          // stopped with Esc: no Stop hook fires, the transcript is the only witness
          if (s.status === 'working' && t.interruptedAt > (s.turnStartedAt || 0)) { s.status = 'idle'; s.interrupted = true; s.background = false; dirty = true; }
        }
        for (const [key, value] of Object.entries(facts)) {
          if (JSON.stringify(value) !== JSON.stringify(s[key])) { s[key] = value; dirty = true; }
        }
        if (settle(s)) dirty = true;
      }
      const still = live.filter((s) => s.status !== 'ended');
      const { locations, currentDesktop: cur } = await locate(still);
      for (const s of still) {
        const loc = locations.get(s.id);
        if (JSON.stringify(loc) !== JSON.stringify(s.location)) { s.location = loc; dirty = true; }
        // the session is called what its tab in iTerm2 or Herdr is called
        if (loc?.name && (s.title !== loc.name || s.termTitle !== loc.name)) { s.title = s.termTitle = loc.name; dirty = true; }
      }
      if (JSON.stringify(cur) !== JSON.stringify(currentDesktop)) { currentDesktop = cur; dirty = true; }
      if (dirty) changed();
    } catch (e) {
      log.error('refresh failed:', e.message);
    } finally { refreshing = false; }
  }
  // token use per profile and project; reads every transcript of the day, so it runs rarely
  let counting = false;
  async function count() {
    if (counting) return;
    counting = true;
    try {
      const next = await scanUsage({ roots, transcripts, projectOf: async (cwd) => (cwd && await gitRepo(cwd)) || path.basename(cwd || '') });
      if (JSON.stringify(next) !== JSON.stringify(usage)) { usage = next; changed(); }
    } catch (e) {
      log.error('usage failed:', e.message);
    } finally { counting = false; }
  }
  let refreshSoon = null;
  const scheduleRefresh = () => { clearTimeout(refreshSoon); refreshSoon = setTimeout(refresh, refreshDelay); };

  // --- http --------------------------------------------------------------------
  // A camera picture comes from the Ring bridge, which only listens on this Mac.
  function passOn(req, res, target) {
    const up = http.get({ host: '127.0.0.1', port: Number(cfg.ringPort) || 4778, path: target }, (from) => {
      res.writeHead(from.statusCode, { 'Content-Type': from.headers['content-type'] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      from.pipe(res);
    });
    up.on('error', () => { if (res.headersSent) res.end(); else send(res, 502, { error: 'ring bridge not running' }); });
    res.on('close', () => up.destroy()); // the viewer left: the bridge ends the call
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    try {
      if (p === '/api/health') return send(res, 200, { ok: true });

      if (p === '/api/event' && req.method === 'POST') {
        const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
        if (!safeEqual(token, cfg.ingestToken)) return send(res, 401, { error: 'unauthorized' });
        const ev = JSON.parse(await readBody(req));
        // a Stop hook that does not list the background work: the subagent files say who still runs
        if (ev?.event === 'Stop' && !Number.isFinite(ev.helpers)) {
          const file = ev.transcript || sessions[ev.sessionId]?.transcript;
          ev.helpers = file ? (await subagentsOf(file)).list.filter((a) => a.background === true).length : 0;
        }
        if (applyEvent(sessions, ev)) { changed(); scheduleRefresh(); }
        return send(res, 204, '');
      }

      if (p === '/api/ring' && req.method === 'POST') {
        const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
        if (!safeEqual(token, cfg.ingestToken)) return send(res, 401, { error: 'unauthorized' });
        if (applyRing(ring, JSON.parse(await readBody(req)))) changed();
        return send(res, 204, '');
      }

      if (p.startsWith('/api/')) {
        if (!safeEqual(viewKey(req, url), cfg.viewToken)) return send(res, 401, { error: 'unauthorized' });
        const cam = p.match(/^\/api\/ring\/(stream|snapshot)\/([\w-]+)$/);
        if (cam) return passOn(req, res, `/${cam[1]}/${cam[2]}`);
        if (p === '/api/state') return send(res, 200, snapshot());
        if (p === '/api/stream') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
          res.write(`retry: 3000\nevent: state\ndata: ${JSON.stringify(snapshot())}\n\n`);
          clients.add(res);
          req.on('close', () => clients.delete(res));
          return;
        }
        if (p === '/api/ack' && req.method === 'POST') {
          const { id, acked = true } = JSON.parse(await readBody(req));
          if (acknowledge(sessions, id, acked !== false)) changed();
          return send(res, 204, '');
        }
        if (p === '/api/wall' && req.method === 'POST') {
          const view = requestedWall(wall, JSON.parse(await readBody(req)));
          if (!view) return send(res, 400, { ok: false, reason: 'unknown-view' });
          if (view !== wall) { wall = view; changed(); }
          return send(res, 200, { ok: true, view });
        }
        if (p === '/api/history') return send(res, 200, history.since(Number(url.searchParams.get('from')) || 0));
        if (p === '/api/answer' && req.method === 'POST') {
          if (!cfg.allowAnswers || !cfg.controlToken) return send(res, 403, { ok: false, reason: 'answers-off' });
          if (!safeEqual(url.searchParams.get('control') || req.headers['x-deck-control'], cfg.controlToken)) return send(res, 403, { ok: false, reason: 'no-control-token' });
          const { id, answer: what } = JSON.parse(await readBody(req));
          const s = sessions[id];
          const block = answerBlock(s);
          if (block) return send(res, 409, { ok: false, reason: block });
          const result = await answer(s, what);
          scheduleRefresh();
          return send(res, result.ok ? 200 : 409, result);
        }
        if (p === '/api/focus' && req.method === 'POST') {
          const { id } = JSON.parse(await readBody(req));
          const s = sessions[id];
          if (!s) return send(res, 404, { ok: false, reason: 'unknown-session' });
          const result = await focus(s);
          scheduleRefresh(); // the window may have moved to the current desktop
          return send(res, result.ok ? 200 : 409, result);
        }
        return send(res, 404, { error: 'not found' });
      }

      // static dashboard (contains no data; data needs the key)
      let file = path.normalize(path.join(dist, p === '/' ? 'index.html' : p));
      if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html');
      if (!fs.existsSync(file)) return send(res, 503, 'Dashboard not built yet: npm run web:build', 'text/plain; charset=utf-8');
      return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
    } catch (e) {
      return send(res, 400, { error: e.message });
    }
  });

  const timers = [];
  /** Starts the periodic SSE ping and refresh. */
  function startTimers() {
    timers.push(setInterval(() => { for (const res of clients) res.write('event: ping\ndata: {}\n\n'); }, 20e3));
    timers.push(setInterval(refresh, 10e3));
    timers.push(setInterval(count, 60e3));
  }
  function close() {
    for (const t of timers) clearInterval(t);
    clearTimeout(saveTimer); clearTimeout(refreshSoon);
    for (const res of clients) res.end();
    clients.clear();
    const closed = new Promise((resolve) => server.close(() => resolve()));
    server.closeAllConnections?.();
    return closed;
  }

  return { server, refresh, count, snapshot, saveNow, startTimers, close, clients, get sessions() { return sessions; } };
}

const isMain = () => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };

if (isMain()) {
  const cfg = loadOrCreateConfig();
  const PORT = Number(process.env.CLAUDE_DECK_PORT || cfg.port);
  const HOST = process.env.CLAUDE_DECK_HOST || cfg.host;
  if (process.argv.includes('--urls')) { console.log(urls(cfg, PORT).join('\n')); process.exit(0); }

  const deck = createDeck({ cfg });
  deck.server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Is the server already running? (lsof -nP -iTCP:${PORT})` : e.message);
    process.exit(1);
  });
  deck.startTimers();
  deck.server.listen(PORT, HOST, async () => {
    console.log(`Claude Deck server listening on ${HOST}:${PORT}`);
    console.log('Dashboard:\n  ' + urls(cfg, PORT).join('\n  '));
    if (await ensureHelper()) console.log('Desktop detection: on'); else console.log('Desktop detection: off (swiftc missing)');
    deck.refresh();
    deck.count();
  });
}
