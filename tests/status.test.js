import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { codexStatus, claudeStatus } from '../src/status.js';

const id = randomUUID();
const now = Date.now();
const event = (type, extra = {}, time = now, kind = 'event_msg') =>
  JSON.stringify({ type: kind, payload: { type, ...extra }, timestamp: new Date(time).toISOString() });
const started = event('task_started');
const complete = event('task_complete');
const call = (name, call_id = '1') => event('function_call', { name, call_id }, now, 'response_item');
const output = event('function_call_output', { call_id: '1' }, now, 'response_item');

function setup(t) {
  mkdirSync('.tmp', { recursive: true });
  const root = mkdtempSync(resolve('.tmp/status-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const dir = join(root, 'sessions', '2027', '01', '01');
  mkdirSync(dir, { recursive: true });
  const env = { CODEX_HOME: root, CLAUDE_CONFIG_DIR: root, LOCALAPPDATA: root, APPDATA: root };
  const file = (suffix = id, time = '01-00-00') => join(dir, 'rollout-2027-01-01T' + time + '-' + suffix + '.jsonl');
  return { root, env, file, write: (...lines) => writeFileSync(file(), lines.join('\n') + '\n') };
}

test('only turn boundaries decide whether work has finished', async t => {
  const { env, write } = setup(t);
  for (const [expected, ...lines] of [
    ['busy', complete, started, call('exec'), output],
    ['busy', started, call('request_user_input_async')],
    ['waiting', started, call('request_user_input')],
    ['busy', started, call('request_user_input'), output],
    ['idle', started, complete, event('token_count')],
    ['idle', started, event('turn_aborted')],
    ['unknown', event('task_started', {}, now - 11 * 60000)],
    ['unknown', complete, '{"payload":'],
    ['unknown', call('exec')]
  ]) {
    write(...lines);
    const result = await codexStatus(id, env, now);
    assert.equal(result.status, expected);
    assert.equal(result.estimated, true);
  }
});

test('read across blocks and use only the newest segment for the exact thread', async t => {
  const { env, write, file } = setup(t);
  assert.equal((await codexStatus(id, env)).status, 'unknown');
  write(started, event('token_count', { padding: 'ż'.repeat(80000) }));
  assert.equal((await codexStatus(id, env)).status, 'busy');
  writeFileSync(file(id + '_' + randomUUID(), '02-00-00'), complete);
  writeFileSync(file(randomUUID() + '_' + id, '03-00-00'), started);
  assert.equal((await codexStatus(id, env)).status, 'idle');
  writeFileSync(file(id + '_' + randomUUID(), '04-00-00') + '.zst', 'compressed');
  assert.equal((await codexStatus(id, env)).reason, 'compressed_history');
});

test('CLI status is read-only and refuses message arguments', t => {
  const { env, write } = setup(t);
  write(complete);
  const run = (...args) => spawnSync(process.execPath, ['cli.js', 'status', ...args], {
    env: { ...process.env, ...env }, encoding: 'utf8'
  });
  for (const args of [['--to', 'codex://threads/' + id], ['--target', 'codex', '--threadId', id]]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { target: 'codex', threadId: id, estimated: true, status: 'idle' });
    assert.match(run(...args, '--message', 'do not send').stderr, /does not accept/);
  }
  assert.equal(run('--to', 'invalid').status, 1);
});

test('Claude reports only a live, unique Desktop process, and never needs inbox credentials', t => {
  const { root, env } = setup(t);
  assert.equal(claudeStatus(id, env).status, 'unknown');
  const local = 'local_' + randomUUID();
  const dir = join(root, 'Claude', 'claude-code-sessions', 'a', 'b');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, local + '.json'), JSON.stringify({ sessionId: local, cliSessionId: id }));
  assert.equal(claudeStatus(id, env).status, 'sleeping');
  const save = (status, spare) => writeFileSync(join(root, 'sessions', process.pid + '.json'),
    JSON.stringify({ sessionId: id, pid: process.pid, entrypoint: 'claude-desktop', status, spare }));
  for (const status of ['busy', 'idle', 'waiting']) {
    save(status, false);
    assert.deepEqual(claudeStatus(id, env), { status, estimated: false });
  }
  save('idle', true);
  assert.equal(claudeStatus(id, env).status, 'unknown');
  save('unexpected', false);
  assert.equal(claudeStatus(id, env).status, 'unknown');
});
