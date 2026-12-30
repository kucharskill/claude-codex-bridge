import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { claudeLink, wakeClaude } from '../src/wake.js';
import { sendClaude } from '../src/claude.js';
import { sendCodex } from '../src/codex.js';

const id = randomUUID();
const local = 'local_' + randomUUID();
const path = '\\\\.\\pipe\\LOCAL\\cc-msg-abc123';

function fixture(t) {
  mkdirSync('.tmp', { recursive: true });
  const root = mkdtempSync(resolve('.tmp/wake-'));
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = root;
  t.after(() => {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
    rmSync(root, { recursive: true, force: true });
  });
  const dir = join(root, 'sessions');
  mkdirSync(dir);
  const desktop = join(root, 'Claude-Data/claude_abc/claude-code-sessions/org/user');
  mkdirSync(desktop, { recursive: true });
  const save = (file, value) => writeFileSync(file, JSON.stringify(value));
  const record = (sessionId, extra = {}) => save(join(desktop, sessionId + '.json'),
    { sessionId, cliSessionId: id, ...extra });
  const start = (spare = false) => {
    save(join(dir, '123.json'), { sessionId: id, pid: 123, entrypoint: 'claude-desktop',
      peerProtocol: 1, procStart: 789, pidDomain: 'win', messagingSocketPath: path, spare });
    const hash = createHash('sha256').update(path.toLowerCase()).digest('hex');
    save(join(dir, '123.' + hash + '.key'), { peerToken: 'a'.repeat(32), procStart: 789, pidDomain: 'win' });
  };
  return { record, start, link: () => claudeLink(id, { LOCALAPPDATA: root }) };
}

test('only an unambiguous local Desktop chat can be opened', t => {
  const { record, link } = fixture(t);
  record(local, { cliSessionId: randomUUID() });
  assert.throws(link, /No matching/);
  record(local, { isArchived: true });
  assert.throws(link, /archived/);
  record(local, { transcriptUnavailable: true });
  assert.throws(link, /transcript/);
  record(local);
  assert.equal(link(), 'claude://claude.ai/epitaxy/' + local);
  record('local_' + randomUUID());
  assert.throws(link, /Multiple/);
});

test('CLI reports one final Claude channel error without exposing the message', { skip: process.platform !== 'win32' }, t => {
  fixture(t);
  const root = process.env.CLAUDE_CONFIG_DIR;
  const result = spawnSync(process.execPath, ['cli.js', '--to', 'claude-code://sessions/' + id,
    '--message', 'private payload'], {
    encoding: 'utf8', env: { ...process.env, LOCALAPPDATA: root, APPDATA: root }
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), 'Claude channel: message not sent. No matching local Claude Desktop chat found.');
});

function socket(mode) {
  const s = new EventEmitter();
  s.destroy = s.setTimeout = s.resume = () => {};
  s.end = (_, done) => mode === 'after' ? s.emit('error', Error()) : done();
  queueMicrotask(() => s.emit(mode === 'before' ? 'error' : 'connect',
    Object.assign(Error('Pipe missing'), { code: 'ENOENT' })));
  return s;
}

test('sleeping Claude opens once, polls without sending, then writes once', async t => {
  const { record, link, start } = fixture(t);
  record(local);
  let opens = 0, writes = 0, polls = 0;
  const wake = (id, probe) => wakeClaude(id, probe, {
    link, open: async uri => { opens++; assert.equal(uri, link()); },
    wait: async () => { if (++polls === 3) start(); }
  });
  assert.deepEqual(await sendClaude(id, 'test', () => { writes++; return socket(); }, wake), {status:'written'});
  assert.deepEqual([opens, polls, writes], [1, 3, 1]);
});

test('the five second budget includes opening the chat', async t => {
  fixture(t);
  let time = 0;
  const wake = (id, probe) => wakeClaude(id, probe, {
    link: () => 'stub', open: async () => { time += 1250; },
    now: () => time, wait: async ms => { time += ms; }
  });
  await assert.rejects(sendClaude(id, 'test', assert.fail, wake), /not sent.*5 seconds/);
  assert.equal(time, 5000);
});

test('Claude retries a failed connection once and never repeats a possible write', async t => {
  fixture(t).start();
  let opens = 0, tries = 0;
  const wake = (_, probe) => { opens++; return probe(); };
  await assert.rejects(sendClaude(id, 'test', () => { tries++; return socket('before'); }, wake), /not sent/);
  assert.deepEqual([opens, tries], [1, 2]);
  await assert.rejects(sendClaude(id, 'test', () => socket('after'), wake), /uncertain/);
  assert.equal(opens, 1);
});

test('a spare Claude session is never written to while waiting for attachment', async t => {
  const { start } = fixture(t);
  start(true);
  let time = 0;
  const wake = (id, probe) => wakeClaude(id, probe, {
    link: () => 'stub', open: async () => {},
    now: () => time, wait: async ms => { time += ms; }
  });
  await assert.rejects(sendClaude(id, 'test', assert.fail, wake), /not sent.*spare/);
  assert.equal(time, 5000);
});

const find = () => ({ exe: resolve('codex.exe'), resume: true });

test('Codex opens a queued chat without submitting again, even if opening fails', async () => {
  for (const resume of [true, false]) {
    for (const fails of [true, false]) {
      let sends = 0, opens = 0;
      const result = await sendCodex(id, 'test', () => ({ ...find(), resume }), async (_, args) => {
        sends++;
        assert.equal(args.includes('--resume'), resume);
        return { stderr: resume ? 'Warning: message was queued, but could not resume thread ' + id : '' };
      }, async () => { opens++; if (fails) throw Error('link unavailable'); });
      assert.deepEqual([sends, opens], [1, 1]);
      assert.equal(result.status, 'queued');
      assert.equal(result.resume, resume ? 'failed' : 'unsupported');
      assert.equal(result.wake, fails ? 'failed' : 'requested');
      if (fails) assert.match(result.warning, /Do not resend/);
    }
  }
});

test('a successful native resume does not open a window', async () => {
  const result = await sendCodex(id, 'test', find, async () => ({ stderr: '' }), assert.fail);
  assert.deepEqual(result, { status: 'queued' });
});
const unavailable = () => { throw Object.assign(Error(), { stderr: 'Error: user message queue is unavailable\n' }); };
test('only a definite offline queue triggers one Codex retry', async () => {
  for (const success of [true, false]) {
    let opens = 0, tries = 0;
    const result = sendCodex(id, 'test', find, () => {
      if (++tries === 1 || !success) unavailable();
    }, () => { opens++; });
    if (success) assert.deepEqual(await result, {status:'queued'});
    else await assert.rejects(result, /still unavailable/);
    assert.deepEqual([opens, tries], [1, 2]);
  }
});

test('Codex distinguishes permanent failures and unknown outcomes without leaking stderr', async () => {
  for (const [error, pattern] of [
    [{ stderr: 'thread not found: ' + id }, /not found/],
    [{ stderr: 'session ' + id + ' is archived' }, /archived/],
    [{ stderr: 'private text' }, /uncertain/],
    [{ killed: true, stderr: 'user message queue is unavailable' }, /timed out/]
  ]) {
    await assert.rejects(sendCodex(id, 'test', find, () => { throw error; }, assert.fail),
      e => pattern.test(e.message) && !e.message.includes('private text'));
  }
});
