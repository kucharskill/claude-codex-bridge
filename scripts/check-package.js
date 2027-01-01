import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import pkg from '../package.json' with { type: 'json' };
import { checkArchive, packageFiles } from './package-files.mjs';

const tmp = resolve('.tmp');
mkdirSync(tmp, { recursive: true });
const dir = mkdtempSync(join(tmp, 'Łódź consumer '));
try {
  const options = { encoding: 'utf8', windowsHide: true };
  const [pack] = Object.values(JSON.parse(execFileSync(process.execPath, [
    process.env.npm_execpath, 'pack', '--json', '--ignore-scripts', '--pack-destination', dir,
  ], options)));
  const archive = readFileSync(join(dir, pack.filename));
  const files = packageFiles();
  assert.equal(checkArchive(process.cwd(), join(dir, pack.filename)), pack.integrity);
  writeFileSync(join(dir, 'package.json'), '{"name":"consumer","private":true}');
  const npx = (...args) => execFileSync(process.execPath, [
    join(dirname(process.env.npm_execpath), 'npx-cli.js'), '-y', '--prefer-online',
    '--package=./' + pack.filename, '--', pkg.name, ...args,
  ], { ...options, cwd: dir, env: { ...process.env, npm_config_cache: join(dir, 'cache'),
    npm_config_ignore_scripts: 'true', npm_config_audit: 'false', npm_config_fund: 'false',
    LOCALAPPDATA: dir, HOME: dir, USERPROFILE: dir, XDG_DATA_HOME: dir, CODEX_HOME: dir } });
  assert.match(npx('--help'), /Usage: claude-codex-send --to codex:\/\/threads\/UUID/);
  assert.equal(npx('--version').trim(), pkg.version);
  const threadId = '12345678-1234-4321-8765-123456789abc';
  const day = join(dir, 'sessions', '2026', '01', '01');
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, 'rollout-2026-01-01T00-00-00-' + threadId + '.jsonl'),
    JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }));
  assert.deepEqual(JSON.parse(npx('status', '--to', 'codex://threads/' + threadId)),
    { target: 'codex', threadId, status: 'idle', estimated: true });
  assert.throws(() => npx('send', '--target', 'codex', '--threadId', 'invalid', '--message', 'test'),
    error => error.status === 1 && String(error.stderr).includes('Expected a UUID'));
  writeFileSync(join(tmp, pack.filename), archive);
  console.log(pack.filename, files.length, 'files verified', pack.integrity);
} finally { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
