import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { createConnection } from 'node:net';
import { wakeClaude } from './wake.js';

function offline(message) {
  return Object.assign(Error(message), { wakeable: true });
}

function json(file) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 65536) throw Error('Invalid Claude session metadata.');
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function endpoint(id, dir) {
  let names;
  try { names = readdirSync(dir); } catch (error) {
    if (error.code === 'ENOENT') throw offline('Claude session registry is missing.');
    throw Error('Claude session registry unavailable.');
  }
  const matches = [];
  for (const name of names) {
    if (!/^[1-9]\d*\.json$/.test(name)) continue;
    let s;
    try { s = json(join(dir, name)); } catch { continue; }
    if (s.sessionId === id && s.entrypoint === 'claude-desktop' && name === s.pid + '.json')
      matches.push(s);
  }
  if (!matches.length) throw offline('No running Claude Desktop Code session for this UUID.');
  if (matches.length > 1) throw Error('Multiple running Claude sessions for this UUID.');
  const s = matches[0];
  if (!s.messagingSocketPath) throw offline('Claude inbox is missing.');
  const path = s.messagingSocketPath.toLowerCase?.();
  if (s.peerProtocol !== 1 || !/^\\\\\.\\pipe\\(?:local\\)?cc-msg-[a-f0-9]+$/.test(path))
    throw Error('Unsupported or missing Claude inbox.');
  const hash = createHash('sha256').update(path).digest('hex');
  let key;
  try { key = json(join(dir, s.pid + '.' + hash + '.key')); }
  catch (error) {
    if (error.code === 'ENOENT') throw offline('Claude inbox key is missing.');
    throw Error('Claude inbox authentication is unavailable.');
  }
  if (!s.procStart || (key.procStartFt ?? key.procStart) !== s.procStart ||
      key.pidDomain !== s.pidDomain || !/^[a-f0-9]{32}$/.test(key.peerToken))
    throw Error('Claude session identity changed or inbox key is invalid.');
  return { path, token: key.peerToken, pid: s.pid };
}

export async function sendClaude(id, message, connect = createConnection, wake = wakeClaude) {
  const dir = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'sessions');
  const probe = () => endpoint(id, dir);
  try {
    try { return await writeClaude(id, message, connect, probe, probe()); }
    catch (error) {
      if (!error.wakeable) throw error;
    }
    const ready = await wake(id, probe);
    return await writeClaude(id, message, connect, probe, ready);
  } catch (error) {
    if (error.uncertain) throw error;
    throw Error('Claude channel: message not sent. ' + error.message);
  }
}

function writeClaude(id, message, connect, probe, first) {
  const from = 'Claude Codex Bridge';
  const text = message.replace(/<(\/?cross-session-message\b)/gi, '&lt;$1');
  const content = '<cross-session-message from-name="' + from + '" from-mode="default">\n' +
    text + '\n</cross-session-message>';
  const data = JSON.stringify({ type: 'user', uuid: randomUUID(), from, session_id: id,
    message: { role: 'user', content } });
  return new Promise((resolve, reject) => {
    const socket = connect(first.path);
    let submitted = false;
    let finished = false;
    const fail = error => {
      if (finished) return;
      finished = true;
      socket.destroy();
      if (submitted) return reject(Object.assign(
        Error('Claude delivery uncertain. Check the conversation before retrying.'), { uncertain: true }));
      if (error?.code === 'EACCES' || error?.code === 'EPERM')
        return reject(Error('Claude inbox access denied.'));
      if (error instanceof Error && !error.wakeable && !error.code)
        return reject(error);
      reject(offline('Claude inbox unavailable or changed.'));
    };
    socket.setTimeout(5000, fail);
    socket.once('error', fail);
    socket.once('close', fail);
    socket.once('connect', () => {
      if (finished) return;
      try {
        const now = probe();
        if (now.path !== first.path || now.pid !== first.pid || now.token !== first.token) return fail();
        const auth = JSON.stringify({ type: 'auth', token: now.token });
        submitted = true;
        socket.end(auth + '\n' + data + '\n', () => {
          if (finished) return;
          finished = true;
          socket.removeListener('close', fail);
          socket.setTimeout(1500, () => socket.destroy());
          socket.resume();
          resolve('written');
        });
      } catch (error) { fail(error); }
    });
  });
}
