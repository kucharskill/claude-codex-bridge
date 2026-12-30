import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

function entries(dir) {
  try { return readdirSync(dir, { withFileTypes: true }); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw Error('Cannot read Claude Desktop session folders.');
  }
}

function folders(root) {
  return entries(root).filter(e => e.isDirectory()).map(e => join(root, e.name));
}

export function claudeLink(id, env = process.env) {
  const roots = [];
  if (env.LOCALAPPDATA) {
    const data = join(env.LOCALAPPDATA, 'Claude-Data');
    for (const dir of entries(data))
      if (dir.isDirectory() && /^claude_[a-z0-9]+$/i.test(dir.name))
        roots.push(join(data, dir.name, 'claude-code-sessions'));
  }
  if (env.APPDATA) roots.push(join(env.APPDATA, 'Claude', 'claude-code-sessions'));
  const matches = [];
  for (const dir of roots.flatMap(folders).flatMap(folders)) {
    for (const file of entries(dir)) {
      if (!file.isFile() || !/^local_[\da-f-]+\.json$/i.test(file.name)) continue;
      const path = join(dir, file.name);
      let record;
      try {
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.size > 4 * 1024 * 1024) continue;
        record = JSON.parse(readFileSync(path, 'utf8'));
      } catch { continue; }
      if (record?.cliSessionId === id && record.sessionId + '.json' === file.name &&
          uuid.test(record.sessionId.slice(6))) matches.push(record);
    }
  }
  if (!matches.length) throw Error('No matching local Claude Desktop chat found.');
  if (matches.length > 1) throw Error('Multiple Claude Desktop chats match this session.');
  const [record] = matches;
  if (record.isArchived) throw Error('Claude Desktop chat is archived.');
  if (record.transcriptUnavailable) throw Error('Claude transcript is unavailable.');
  return 'claude://claude.ai/epitaxy/' + record.sessionId;
}

async function openChat(link, timeout) {
  const shell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  try {
    await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-Command',
      'Start-Process -FilePath $env:BRIDGE_CHAT_LINK -ErrorAction Stop'], {
      env: { ...process.env, BRIDGE_CHAT_LINK: link }, windowsHide: true, timeout
    });
  } catch (error) {
    throw Error(error.killed ? 'Opening the chat timed out.' : 'Could not open the Desktop chat link.');
  }
}

export async function wakeCodex(id) {
  if (!uuid.test(id)) throw Error('Invalid Codex thread UUID.');
  const deadline = performance.now() + 5000;
  await openChat('codex://threads/' + id, 5000);
  // Codex exposes no inbox to probe. Give Desktop time to attach to the queue.
  await sleep(Math.max(0, Math.min(1000, deadline - performance.now())));
}

export async function wakeClaude(id, probe, {
  link = claudeLink, open = openChat, now = () => performance.now(), wait = sleep
} = {}) {
  const deadline = now() + 5000;
  const uri = link(id);
  const timeout = Math.floor(deadline - now());
  if (timeout <= 0) throw Error('Claude session lookup timed out.');
  await open(uri, timeout);
  let reason = 'Claude inbox unavailable.';
  while (now() < deadline) {
    try { return probe(); }
    catch (error) {
      if (!error.wakeable) throw error;
      reason = error.message;
    }
    await wait(Math.max(0, Math.min(100, deadline - now())));
  }
  throw Error('Claude did not become ready within 5 seconds. ' + reason);
}
