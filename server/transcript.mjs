// Reads Claude Code session transcripts (the .jsonl files the hooks point at) for what the hooks
// do not say: the tool a session is on, its context size, whether its last answer ends with a
// question, whether the turn was interrupted, its subagents and its token use.
//
// A file is read incrementally: each call only parses what was appended since the last one.
// The transcript format is not a documented interface; every field is read defensively and a
// line that does not fit is skipped.
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

const clip = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

export const BUCKET_MS = 10 * 60e3; // token use is kept per 10 minutes
const KEEP_MS = 8 * 86400e3;
const CHUNK = 1 << 20;
const WANTED = ['"type":"assistant"', '"type":"user"', '"type":"call-started"'];

/** True when the last line of an answer is a question to the reader. */
export function endsWithQuestion(text) {
  const last = String(text || '').trim().split('\n').pop().replace(/[\s*_`>)\]"'»“”]+$/g, '');
  return last.endsWith('?');
}

/** The question an answer ends with, without Markdown marks; '' when it does not end with one. */
export function lastQuestion(text) {
  if (!endsWithQuestion(text)) return '';
  return clip(String(text).trim().split('\n').pop().replace(/^[\s>#*_`-]+/, '').replace(/[*_`]+/g, ''), 240);
}

/** The part of a tool call worth showing: the command, the file, the search. */
export function toolDetail(name, input = {}) {
  if (name === 'Bash') return { label: clip(input.description, 80), detail: clip(input.command, 300) };
  if (input.file_path || input.notebook_path) return { label: path.basename(input.file_path || input.notebook_path), detail: clip(input.file_path || input.notebook_path, 300) };
  const detail = input.description || input.pattern || input.query || input.url || input.skill || '';
  return { label: clip(detail, 80), detail: clip(detail, 300) };
}

const fresh = () => ({
  offset: 0, rest: '', decoder: new StringDecoder('utf8'), seen: new Set(), buckets: new Map(),
  cwd: '', model: '', context: 0, lastText: '', interruptedAt: 0, pending: new Map(), lastTool: null, activityAt: 0,
});

const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n') : '');

/** Applies one transcript entry to the state of its file. */
export function applyEntry(st, e) {
  if (!e || typeof e !== 'object') return;
  const ts = Date.parse(e.timestamp) || 0;
  if (ts > st.activityAt) st.activityAt = ts;
  if (e.cwd && !st.cwd) st.cwd = e.cwd;

  if (e.type === 'call-started') {
    const t = st.pending.get(e.toolUseId);
    if (t) t.started = true;
    return;
  }
  const msg = e.message;
  if (!msg) return;

  if (e.type === 'assistant') {
    const u = msg.usage;
    if (u && msg.id && !st.seen.has(msg.id)) { // several lines share one API answer and its usage
      st.seen.add(msg.id);
      const spent = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0);
      const key = Math.floor((ts || Date.now()) / BUCKET_MS) * BUCKET_MS;
      st.buckets.set(key, (st.buckets.get(key) || 0) + spent);
      if (!e.isSidechain) st.context = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    }
    if (e.isSidechain) return;
    if (msg.model) st.model = msg.model;
    st.interruptedAt = 0;
    for (const c of Array.isArray(msg.content) ? msg.content : []) {
      if (c?.type === 'text' && c.text?.trim()) st.lastText = c.text;
      if (c?.type === 'tool_use') {
        const tool = { name: c.name, ...toolDetail(c.name, c.input), at: ts, started: false };
        st.pending.set(c.id, tool);
        st.lastTool = tool;
      }
    }
    return;
  }

  if (e.type === 'user' && !e.isSidechain) {
    const results = Array.isArray(msg.content) ? msg.content.filter((c) => c?.type === 'tool_result') : [];
    if (results.length) { for (const r of results) st.pending.delete(r.tool_use_id); return; }
    if (e.isMeta) return;
    st.pending.clear();
    if (textOf(msg.content).startsWith('[Request interrupted')) { st.interruptedAt = ts || Date.now(); return; }
    // a new prompt: what the last turn left behind no longer describes the session
    st.interruptedAt = 0; st.lastText = ''; st.lastTool = null;
  }
}

/** What the dashboard needs to know about one session. */
export function summarize(st) {
  const open = [...st.pending.values()].pop();
  const t = open || st.lastTool;
  return {
    activityAt: st.activityAt,
    context: st.context,
    model: st.model,
    asks: endsWithQuestion(st.lastText),
    question: lastQuestion(st.lastText), // the clipped lastMessage of the hook has lost its end
    interruptedAt: st.interruptedAt, // when the turn was stopped with Esc, 0 otherwise
    // ask: called but not started (a permission prompt, or about to start); run: running; done: finished
    tool: t ? { name: t.name, label: t.label, detail: t.detail, state: !open ? 'done' : open.started ? 'run' : 'ask' } : null,
  };
}

export function createTranscripts({ now = Date.now } = {}) {
  const files = new Map();

  async function advance(file) {
    let st = files.get(file);
    const fh = await fs.promises.open(file, 'r');
    try {
      const { size } = await fh.stat();
      if (!st || size < st.offset) { st = fresh(); files.set(file, st); } // new, or rewritten
      const buf = Buffer.allocUnsafe(Math.min(CHUNK, Math.max(1, size - st.offset)));
      while (st.offset < size) {
        const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, size - st.offset), st.offset);
        if (!bytesRead) break;
        st.offset += bytesRead;
        const lines = (st.rest + st.decoder.write(buf.subarray(0, bytesRead))).split('\n');
        st.rest = lines.pop();
        for (const line of lines) {
          if (!WANTED.some((w) => line.includes(w))) continue; // skips the large request blobs unparsed
          try { applyEntry(st, JSON.parse(line)); } catch {}
        }
      }
    } finally { await fh.close(); }
    const old = now() - KEEP_MS;
    for (const key of st.buckets.keys()) if (key < old) st.buckets.delete(key);
    return st;
  }

  return {
    /** Summary of a session transcript, null when it cannot be read. */
    async read(file) { try { return summarize(await advance(file)); } catch { return null; } },
    /** Token use of any transcript: { cwd, buckets: Map<bucket start, tokens> }, null when unreadable. */
    async usage(file) { try { const st = await advance(file); return { cwd: st.cwd, buckets: st.buckets }; } catch { return null; } },
    forget(file) { files.delete(file); },
    get size() { return files.size; },
  };
}

// --- subagents -------------------------------------------------------------------
// Each subagent of a session writes <transcript without .jsonl>/subagents/agent-<id>.jsonl, with a
// .meta.json beside it that gets "finished": true when the agent is through. One whose meta is
// not finished counts as running, unless it wrote nothing for `stale` (killed without a mark).
// Without a readable meta file, one that wrote within `window` counts as running.
export function createSubagents({ window = 3 * 60e3, stale = 30 * 60e3, now = Date.now } = {}) {
  const metas = new Map(); // meta file -> { mtime, value }
  async function metaOf(file) {
    let mtime;
    try { mtime = (await fs.promises.stat(file)).mtimeMs; } catch { return null; }
    const hit = metas.get(file);
    if (hit && hit.mtime === mtime) return hit.value;
    let value = null;
    try {
      const j = JSON.parse(await fs.promises.readFile(file, 'utf8'));
      value = { type: j.agentType || '', description: clip(j.description, 80), background: j.requestShape === 'background', finished: Boolean(j.finished) };
    } catch {}
    metas.set(file, { mtime, value });
    return value;
  }
  return async function subagentsOf(transcript) {
    const dir = path.join(String(transcript || '').replace(/\.jsonl$/, ''), 'subagents');
    let names;
    try { names = await fs.promises.readdir(dir); } catch { return { list: [], activityAt: 0 }; }
    const list = [];
    let activityAt = 0;
    for (const name of names) {
      const m = name.match(/^agent-(.+)\.jsonl$/);
      if (!m) continue;
      let at = 0;
      try { at = (await fs.promises.stat(path.join(dir, name))).mtimeMs; } catch { continue; }
      if (at > activityAt) activityAt = at;
      const meta = await metaOf(path.join(dir, `agent-${m[1]}.meta.json`));
      const quiet = now() - at;
      if (meta ? meta.finished || quiet > stale : quiet > window) continue;
      list.push({ id: m[1], type: meta?.type || '', description: meta?.description || '', background: Boolean(meta?.background) });
    }
    list.sort((a, b) => a.id.localeCompare(b.id));
    return { list, activityAt: Math.round(activityAt) };
  };
}
