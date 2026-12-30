import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, readdir, mkdir, writeFile, rename, rm, stat } from 'node:fs/promises';
import { join, isAbsolute, delimiter, dirname, basename, normalize } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { wakeCodex } from './wake.js';

const run = promisify(execFile);
const env = process.env;
const options = { windowsHide: true, timeout: 8000, encoding: 'utf8' };
const programFiles = env.ProgramW6432 || env.ProgramFiles;
const apps = programFiles && join(programFiles, 'WindowsApps');
const cache = join(tmpdir(), 'claude-codex-bridge', 'codex.json');
const packageName = /^OpenAI\.Codex_\d+(?:\.\d+)+_\w+__2p2nqsd0c76g0$/i;
const bundled = root => join(root, 'app', 'resources', 'codex.exe');

async function shell(script) {
  const exe = join(env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const { stdout } = await run(exe, ['-NoProfile', '-NonInteractive', '-Command',
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' + script], options);
  return stdout.split(/\r?\n/).filter(Boolean);
}

export function runningCli(file) {
  return /[\\/]app[\\/]codex\.exe$/i.test(file) ? join(dirname(file), 'resources', 'codex.exe') : file;
}

async function remembered() {
  const { path } = JSON.parse(await readFile(cache, 'utf8'));
  // A writable cache must never introduce an arbitrary executable.
  const pkg = dirname(dirname(dirname(path)));
  return apps && packageName.test(basename(pkg)) &&
    bundled(join(apps, basename(pkg))).toLowerCase() === path.toLowerCase() ? [path] : [];
}

async function remember(path) {
  const tmp = cache + '.' + randomUUID();
  await mkdir(dirname(cache), { recursive: true });
  try {
    await writeFile(tmp, JSON.stringify({ path }), { flag: 'wx' });
    await rename(tmp, cache);
  } finally { await rm(tmp, { force: true }); }
}

function sources() {
  return [
    () => (env.PATH || '').split(delimiter).map(s => s.replace(/^"|"$/g, ''))
      .filter(isAbsolute).map(dir => join(dir, 'codex.exe')),
    async () => (await shell('(Get-Process -Name codex -ErrorAction SilentlyContinue).Path'))
      .filter(p => [programFiles, env.ProgramFiles, env.LOCALAPPDATA].some(root =>
        root && normalize(p).toLowerCase().startsWith(normalize(root).toLowerCase() + '\\')))
      .map(runningCli),
    remembered,
    async () => (await shell('(Get-AppxPackage -Name OpenAI.Codex).InstallLocation')).map(bundled),
    async () => (await readdir(apps)).filter(n => packageName.test(n))
      .sort((a,b) => b.localeCompare(a, 'en', { numeric: true })).map(n => bundled(join(apps, n))),
    () => [env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs'), programFiles]
      .filter(Boolean).map(root => join(root, 'Codex/resources/codex.exe'))
  ];
}

async function supportsQueue(file) {
  if (!(await stat(file)).isFile()) return false;
  const { stdout } = await run(file, ['queue', '--help'], options);
  return stdout.includes('--thread') && stdout.includes('--message');
}

export async function discover(groups = sources(), probe = supportsQueue) {
  const seen = new Set();
  for (const group of groups) {
    let files;
    try { files = await group(); } catch { continue; }
    for (const file of files) {
      if (!isAbsolute(file) || basename(file).toLowerCase() !== 'codex.exe') continue;
      const key = normalize(file).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      try { if (await probe(file)) return file; } catch { /* Try the next candidate. */ }
    }
  }
  throw Error('No compatible codex.exe found. Check that Codex supports queue --help.');
}

function rejected(reason) {
  return Error('Codex channel: message not sent. ' + reason);
}

export async function sendCodex(id, message, find = discover, execute = run, wake = wakeCodex) {
  let exe;
  try { exe = await find(); }
  catch { throw rejected('No compatible codex.exe with queue support found.'); }
  if (find === discover) await remember(exe).catch(() => {});
  for (let attempt = 0; ; attempt++) {
    try {
      await execute(exe, ['queue', '--thread', id, '--message=' + message], {
        ...options, timeout: 30000, env: { ...env, PATH: dirname(exe) + delimiter + (env.PATH || '') }
      });
      return 'queued';
    } catch (error) {
      if (error.code === 'ENOENT') throw rejected('Codex executable not found.');
      if (['EACCES', 'EPERM'].includes(error.code)) throw rejected('Cannot start Codex. Access denied.');
      if (error.code === 'E2BIG') throw rejected('Message exceeds the command line limit.');
      const uncertain = ' Delivery uncertain. Check the conversation before retrying.';
      if (error.killed || error.signal || error.code === 'ETIMEDOUT')
        throw Error('Codex queue timed out or was interrupted.' + uncertain);
      const reason = String(error.stderr || '').trim();
      if (reason.includes('thread not found: ' + id)) throw rejected('Thread not found.');
      if (reason.includes('session ' + id + ' is archived')) throw rejected('Thread is archived.');
      if (reason.includes('does not support thread/queue/add')) throw rejected('Server does not support queueing.');
      if (reason.includes('direct app-server input is not allowed'))
        throw rejected('Direct input to this agent is not allowed.');
      // The server checks service availability before enqueue_item. Other errors
      // may occur after enqueueing, so never replay an ambiguous submission.
      if (!reason.endsWith('user message queue is unavailable'))
        throw Error('Codex queue failed.' + uncertain);
      if (attempt) throw rejected('Message queue still unavailable after opening the chat.');
      try { await wake(id); }
      catch (err) { throw rejected('Queue unavailable. ' + err.message); }
    }
  }
}
