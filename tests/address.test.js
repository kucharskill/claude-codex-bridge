import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { prepareMessage } from '../src/address.js';

const a = randomUUID(), b = randomUUID();
const codex = `codex://threads/${a}`;
const claude = `claude-code://sessions/${b}`;
const message = 'Cześć!\nCo sądzisz o "tym"?';

test('plain text reply addresses work in both directions', () => {
  const first = prepareMessage({ to: claude, message }, { CODEX_THREAD_ID: a });
  assert.deepEqual(first, { target: 'claude', threadId: b, message: `[From: ${codex}]\n\n${message}` });
  const reply = prepareMessage({ to: codex, message }, { CLAUDE_CODE_SESSION_ID: b });
  assert.deepEqual(reply, { target: 'codex', threadId: a, message: `[From: ${claude}]\n\n${message}` });
});

test('skip missing, invalid, ambiguous and self addresses', () => {
  for (const env of [{}, { CODEX_THREAD_ID: 'invalid' }, { CODEX_THREAD_ID: a.toUpperCase() },
    { CODEX_THREAD_ID: b, CLAUDE_CODE_SESSION_ID: a }])
    assert.equal(prepareMessage({ to: codex, message }, env).message, message);
  assert.equal(prepareMessage({ to: claude, message }, { CLAUDE_CODE_SESSION_ID: b }).message, message);
});

test('legacy flags still sign messages to another conversation', () => {
  for (const target of ['codex', 'claude'])
    assert.equal(prepareMessage({ target, threadId: b, message }, { CODEX_THREAD_ID: a }).message,
      `[From: ${codex}]\n\n${message}`);
});

test('reject mixed destinations, malformed addresses and blank messages before delivery', () => {
  for (const options of [{ target: 'claude' }, { threadId: a }, { to: codex + '?x' },
    { to: 'https://example.org' }, { to: '' }, { message: '  ' }])
    assert.throws(() => prepareMessage({ to: codex, message, ...options }, { CODEX_THREAD_ID: a }));
});
