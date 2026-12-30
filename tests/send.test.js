import test from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { discover, runningCli, sendCodex } from '../src/codex.js';
import { endpoint, sendClaude } from '../src/claude.js';

test('reject invalid input before discovery', () => {
  for (const args of [
    ['--target','codex','--threadId','not-a-uuid','--message','test'],
    ['--target','claude','--threadId',randomUUID(),'--message','  '],
    ['--target','unknown','--threadId',randomUUID(),'--message','test'],
    ['--target','codex','--threadId',randomUUID(),'--message','a','--message','b']
  ]) {
    const run = spawnSync(process.execPath,['cli.js','send',...args],{encoding:'utf8'});
    assert.equal(run.status,1);
    assert.match(run.stderr,/Expected|Duplicate/);
  }
});

test('skip duplicates, invalid paths and incompatible versions', async () => {
  const gui = resolve('app/codex.exe');
  const cli = resolve('app/resources/codex.exe');
  assert.equal(runningCli(gui), cli);
  const seen = [];
  const found = await discover([() => ['codex.exe', gui, gui], () => { throw Error(); },
    () => [cli], () => [resolve('extra/codex.exe')]], async file => {
    seen.push(file);
    return file === cli;
  });
  assert.equal(found,cli);
  assert.deepEqual(seen,[gui,cli]);
});

test('a stale cache entry falls through to the next installed version', async () => {
  const stale = resolve('old/codex.exe');
  const current = resolve('current/codex.exe');
  const file = await discover([() => [], () => [], () => [stale], () => [current]],
    async candidate => {
      if (candidate === stale) throw Error('ENOENT');
      return candidate === current;
    });
  assert.equal(file, current);
});

test('Codex uses a single literal argument and never retries a submission', async () => {
  const id = randomUUID();
  const msg = '-hello "世界" & %PATH%\n$HOME';
  let calls = 0;
  let received;
  await assert.rejects(sendCodex(id,msg,async () => ({ exe: resolve('codex.exe'), resume: true }),async (_,args) => {
    calls++;
    received = args;
    throw Error('timeout');
  }),/before retrying/);
  assert.equal(calls,1);
  assert.deepEqual(received,['queue','--thread',id,'--message='+msg,'--resume']);
});

test('Claude checks the exact session, key and authenticated frame', {skip: process.platform !== 'win32'}, async t => {
  mkdirSync('.tmp',{recursive:true});
  const tmp = mkdtempSync(resolve('.tmp','pipe-'));
  const dir = join(tmp,'sessions');
  mkdirSync(dir);
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = tmp;
  t.after(() => {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
    rmSync(tmp,{recursive:true,force:true});
  });
  const id = randomUUID();
  const path = '\\\\.\\pipe\\LOCAL\\cc-msg-' + randomUUID().replaceAll('-','');
  const token = randomUUID().replaceAll('-','');
  const s = { sessionId:id, pid:process.pid, entrypoint:'claude-desktop', peerProtocol:1,
    procStart:123, pidDomain:'win', messagingSocketPath:path };
  const save = (name, value) => writeFileSync(join(dir,name),JSON.stringify(value));
  save(s.pid+'.json',s);
  const keyFile = s.pid+'.'+createHash('sha256').update(path.toLowerCase()).digest('hex')+'.key';
  save(keyFile,{peerToken:token,procStart:124,pidDomain:'win'});
  assert.throws(() => endpoint(id,dir),/identity/);
  save(keyFile,{peerToken:token,procStart:123,pidDomain:'win'});
  assert.throws(() => endpoint(randomUUID(),dir),/No running/);
  const server = createServer();
  t.after(() => server.close());
  server.listen(path);
  await once(server,'listening');
  const incoming = once(server,'connection');
  const status = sendClaude(id,'Test\nŁódź');
  const [socket] = await incoming;
  let raw = '';
  for await (const chunk of socket) raw += chunk.toString();
  assert.deepEqual(await status,{status:'written'});
  const lines = raw.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(lines.length,2);
  assert.deepEqual(lines[0],{type:'auth',token});
  assert.equal(lines[1].session_id,id);
  assert.ok(lines[1].message.content.includes('Test\nŁódź'));
  save('123.json',{...s,pid:123});
  assert.throws(()=>endpoint(id,dir),/Multiple running/);
});
