import { readdir, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { desktopSessions } from './claude.js';
import { claudeLink } from './wake.js';

const unknown = reason => ({ status: 'unknown', estimated: true, reason });
const staleMs = 10 * 60 * 1000;

export function claudeStatus(id, env = process.env) {
  const dir = join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'sessions');
  let matches;
  try { matches = desktopSessions(id, dir); }
  catch (error) {
    if (!error.wakeable) return unknown('registry_unavailable');
    matches = [];
  }
  if (!matches.length) {
    try { claudeLink(id, env); }
    catch { return unknown('session_unavailable'); }
    return { status: 'sleeping', estimated: true };
  }
  if (matches.length !== 1) return unknown('ambiguous_session');
  const [session] = matches;
  if (session.spare) return unknown('spare');
  if (!Number.isSafeInteger(session.pid) || session.pid <= 0) return unknown('invalid_pid');
  try { process.kill(session.pid, 0); }
  catch { return unknown('process_unavailable'); }
  if (!['busy', 'idle', 'waiting'].includes(session.status)) return unknown('unrecognized_status');
  return { status: session.status, estimated: false };
}

// Rotated files carry the original thread UUID followed by a segment UUID.
// Match only the first UUID, and prefer the newest segment by its timestamp.
async function latestFile(dir, id, depth = 0) {
  const entries = await readdir(dir, { withFileTypes: true });
  if (depth < 3) {
    const digits = depth === 0 ? /^\d{4}$/ : /^\d{2}$/;
    for (const name of entries.filter(e => e.isDirectory() && digits.test(e.name))
      .map(e => e.name).sort().reverse()) {
      const file = await latestFile(join(dir, name), id, depth + 1);
      if (file) return file;
    }
    return;
  }
  const name = entries.filter(e => e.isFile()).map(e => e.name).filter(name => {
    const match = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([\da-f-]{36})(?:_[\da-f-]{36})?\.jsonl(?:\.zst)?$/i.exec(name);
    return match && match[1].toLowerCase() === id;
  }).sort().at(-1);
  if (name) return join(dir, name);
}

// Scan backwards in bounded blocks. Never return message bodies or tool arguments.
async function inspect(file, now) {
  const size = (await file.stat()).size;
  const limit = Math.max(0, size - 4 * 1024 * 1024);
  let pos = size, lastActivity = 0, pending = false;
  const fragments = [];
  const answered = new Set();
  while (pos > limit) {
    const length = Math.min(65536, pos - limit);
    pos -= length;
    const block = Buffer.alloc(length);
    const { bytesRead } = await file.read(block, 0, length, pos);
    if (bytesRead !== length) return unknown('history_changed');
    let end = block.length;
    while (end > 0) {
      const boundary = block.lastIndexOf(10, end - 1);
      if (boundary < 0 && pos > 0) {
        fragments.push(block.subarray(0, end));
        break;
      }
      const piece = block.subarray(boundary + 1, end);
      const line = (fragments.length ? Buffer.concat([piece, ...fragments.reverse()]) : piece)
        .toString('utf8').trim();
      fragments.length = 0;
      end = boundary;
      if (!line) continue;
      const { type, payload, timestamp } = JSON.parse(line);
      if (type === 'response_item' && payload?.type === 'function_call_output' && payload.call_id)
        answered.add(payload.call_id);
      if (type === 'response_item' && payload?.type === 'function_call' &&
          payload.name === 'request_user_input' && payload.call_id && !answered.has(payload.call_id))
        pending = true;
      if (type === 'response_item' || type === 'token_usage_record' || type === 'event_msg')
        lastActivity ||= Date.parse(timestamp);
      if (type !== 'event_msg') continue;
      if (['task_complete', 'turn_aborted'].includes(payload?.type))
        return { status: 'idle', estimated: true };
      if (payload?.type === 'task_started') {
        if (!lastActivity || now - lastActivity > staleMs || lastActivity > now + 60000)
          return unknown('stale_turn');
        return { status: pending ? 'waiting' : 'busy', estimated: true };
      }
    }
  }
  return unknown('no_turn_boundary');
}

export async function codexStatus(id, env = process.env, now = Date.now()) {
  const root = env.CODEX_HOME || join(homedir(), '.codex');
  try {
    const path = await latestFile(join(root, 'sessions'), id);
    if (!path) return unknown('history_not_found');
    if (path.endsWith('.zst')) return unknown('compressed_history');
    const file = await open(path, 'r');
    try { return await inspect(file, now); }
    finally { await file.close(); }
  } catch (error) {
    return unknown(error instanceof SyntaxError ? 'incomplete_history' : 'history_unavailable');
  }
}
