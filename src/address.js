import { sendCodex } from './codex.js';
import { sendClaude } from './claude.js';
import { codexStatus, claudeStatus } from './status.js';

const routes = [
  { app: 'codex', label: 'Codex', prefix: 'codex://threads/', key: 'CODEX_THREAD_ID', send: sendCodex, status: codexStatus },
  { app: 'claude', label: 'Claude', prefix: 'claude-code://sessions/', key: 'CLAUDE_CODE_SESSION_ID', send: sendClaude, status: claudeStatus }
];

export const statusTargets = routes.filter(r => r.status).map(r => r.label).join(', ');

export async function readStatus(values) {
  const { target, threadId } = destination(values);
  const route = routes.find(r => r.app === target);
  if (!route.status) throw Error('Agent status is not supported for ' + route.label + '.');
  return { target, threadId, ...await route.status(threadId) };
}

export function sendMessage({ target, threadId, message }) {
  return routes.find(route => route.app === target).send(threadId, message);
}
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function destination({ to, target, threadId }) {
  if (to !== undefined) {
    if (target !== undefined || threadId !== undefined)
      throw Error('Use either --to or --target with --threadId.');
    const route = routes.find(r => to.startsWith(r.prefix));
    if (!route) throw Error('Unknown --to address. See --help.');
    target = route.app;
    threadId = to.slice(route.prefix.length);
  }
  if (!routes.some(r => r.app === target)) throw Error('Expected --target codex or claude.');
  if (!uuid.test(threadId)) throw Error(to ? 'Expected a UUID in --to.' : 'Expected a UUID for --threadId.');
  return { target, threadId: threadId.toLowerCase() };
}

export function prepareMessage(values, env) {
  const { target, threadId } = destination(values);
  let { message } = values;
  if (!message?.trim()) throw Error('Expected a nonempty --message.');

  const senders = routes.filter(r => uuid.test(env[r.key]));
  if (senders.length === 1) {
    const { app, prefix, key } = senders[0];
    const id = env[key].toLowerCase();
    if (app !== target || id !== threadId) {
      const agent = senders[0].label;
      const footer = `-- Wiadomość wysłana przez agenta ${agent} za pomocą narzędzia claude-codex-send.`;
      message = `[From: ${prefix}${id}]\n\n${message}\n\n${footer}`;
    }
  }
  return { target, threadId, message };
}
