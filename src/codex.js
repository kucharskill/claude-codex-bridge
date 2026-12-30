import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, readdir, mkdir, writeFile, rename, rm, stat } from 'node:fs/promises';
import { join, isAbsolute, delimiter, dirname, basename, normalize } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { wakeCodex } from './wake.js';
import { deliver, offline, uncertain } from './delivery.js';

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

async function queueCapabilities(file) {
  if (!(await stat(file)).isFile()) return false;
  const { stdout } = await run(file, ['queue', '--help'], options);
  if (!stdout.includes('--thread') || !stdout.includes('--message')) return false;
  return { resume: /(?:^|\s)--resume(?:\s|$)/m.test(stdout) };
}

export async function discover(groups = sources(), probe = queueCapabilities) {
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

async function findCli() {
  let capabilities;
  const exe = await discover(undefined, async file => {
    capabilities = await queueCapabilities(file);
    return capabilities;
  });
  await remember(exe).catch(() => {});
  return { exe, ...capabilities };
}

export async function sendCodex(id, message, find = findCli, execute = run, wake = wakeCodex) {
  let cli;
  return deliver({
    name: 'Codex',
    wake: () => wake(id),
    async send() {
      if (!cli) {
        try { cli = await find(); }
        catch { throw Error('No compatible codex.exe with queue support found.'); }
      }
      return queue(cli.exe, id, message, execute, cli.resume);
    }
  });
}

async function queue(exe, id, message, execute, resume) {
  const args = ['queue', '--thread', id, '--message=' + message];
  if (resume) args.push('--resume');
  try {
    const result = await execute(exe, args, {
      ...options, timeout: 30000, env: { ...env, PATH: dirname(exe) + delimiter + (env.PATH || '') }
    });
    // Queueing succeeds even when the subsequent resume fails. Never enqueue again.
    if (!resume || /could not resume thread/i.test(result?.stderr || '')) {
      return { status: 'queued', resume: resume ? 'failed' : 'unsupported', needsWake: true };
    }
    return { status: 'queued' };
  } catch (error) {
    if (error.code === 'ENOENT') throw Error('Codex executable not found.');
    if (['EACCES', 'EPERM'].includes(error.code)) throw Error('Cannot start Codex. Access denied.');
    if (error.code === 'E2BIG') throw Error('Message exceeds the command line limit.');
    if (error.killed || error.signal || error.code === 'ETIMEDOUT')
      throw uncertain('Codex queue timed out or was interrupted.');
    const reason = String(error.stderr || '').trim();
    if (reason.includes('thread not found: ' + id)) throw Error('Thread not found.');
    if (reason.includes('session ' + id + ' is archived')) throw Error('Thread is archived.');
    if (reason.includes('does not support thread/queue/add')) throw Error('Server does not support queueing.');
    if (reason.includes('direct app-server input is not allowed'))
      throw Error('Direct input to this agent is not allowed.');
    if (reason.endsWith('user message queue is unavailable'))
      throw offline('Message queue still unavailable after opening the chat.');
    throw uncertain('Codex queue failed.');
  }
}
