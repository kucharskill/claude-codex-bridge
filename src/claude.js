import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { createConnection } from 'node:net';

function json(file) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 65536) throw Error('Invalid Claude session metadata.');
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function endpoint(id, dir) {
  let names;
  try { names = readdirSync(dir); } catch { throw Error('Claude session registry unavailable.'); }
  const matches = [];
  for (const name of names) {
    if (!/^[1-9]\d*\.json$/.test(name)) continue;
    let s;
    try { s = json(join(dir, name)); } catch { continue; }
    if (s.sessionId === id && s.entrypoint === 'claude-desktop' && name === s.pid + '.json')
      matches.push(s);
  }
  if (matches.length !== 1) throw Error('Expected exactly one running Claude Desktop Code session for this UUID.');
  const s = matches[0];
  const path = s.messagingSocketPath?.toLowerCase();
  if (s.peerProtocol !== 1 || !/^\\\\\.\\pipe\\(?:local\\)?cc-msg-[a-f0-9]+$/.test(path))
    throw Error('Unsupported or missing Claude inbox.');
  const hash = createHash('sha256').update(path).digest('hex');
  let key;
  try { key = json(join(dir, s.pid + '.' + hash + '.key')); }
  catch { throw Error('Claude inbox authentication is unavailable.'); }
  if (!s.procStart || (key.procStartFt ?? key.procStart) !== s.procStart ||
      key.pidDomain !== s.pidDomain || !/^[a-f0-9]{32}$/.test(key.peerToken))
    throw Error('Claude session identity changed or inbox key is invalid.');
  return { path, token: key.peerToken, pid: s.pid };
}

export async function sendClaude(id, message, connect = createConnection) {
  const dir = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'sessions');
  const first = endpoint(id, dir);
  const from = 'Claude Codex Bridge';
  const text = message.replace(/<(\/?cross-session-message\b)/gi, '&lt;$1');
  const content = '<cross-session-message from-name="' + from + '" from-mode="default">\n' +
    text + '\n</cross-session-message>';
  const data = JSON.stringify({ type: 'user', uuid: randomUUID(), from, session_id: id,
    message: { role: 'user', content } });
  return new Promise((resolve, reject) => {
    const socket = connect(first.path);
    let submitted = false;
    const fail = () => {
      socket.destroy();
      reject(Error(submitted ? 'Claude delivery uncertain. Check the conversation before retrying.'
        : 'Claude inbox unavailable or changed. No message sent.'));
    };
    socket.setTimeout(5000, fail);
    socket.once('error', fail);
    socket.once('close', fail);
    socket.once('connect', () => {
      try {
        const now = endpoint(id, dir);
        if (now.path !== first.path || now.pid !== first.pid || now.token !== first.token) return fail();
        const auth = JSON.stringify({ type: 'auth', token: now.token });
        submitted = true;
        socket.end(auth + '\n' + data + '\n', () => {
          socket.removeListener('close', fail);
          socket.setTimeout(1500, () => socket.destroy());
          socket.resume();
          resolve('written');
        });
      } catch { fail(); }
    });
  });
}
