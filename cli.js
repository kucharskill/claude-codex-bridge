#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { prepareMessage, sendMessage, readStatus, statusTargets } from './src/address.js';

const help = `Send a message or check conversation activity on Windows.

Usage: claude-codex-send --to codex://threads/UUID --message "Text"
       claude-codex-send --to claude-code://sessions/UUID --message "Text"
       claude-codex-send --target codex|claude --threadId UUID --message "Text"
       claude-codex-send status --to ADDRESS

Status supports ${statusTargets}. It never sends a message or wakes a chat.
Codex activity is estimated from local history. Idle includes unloaded chats.
Claude uses live session status. Unknown means there is insufficient evidence.

The legacy send subcommand is optional. Use the Claude Code session UUID.
claude-code://sessions/ is a bridge address. Copy either address into --to.
Messages include a plain text From header and footer when one sender is detected,
except when sending to the same conversation.
Codex queues once and requests resume. If resume fails or is unsupported,
the bridge opens the chat without sending again. Older messages may run first.
An offline channel can trigger one wake and one retry before submission.
Startup waits up to 5 seconds. Uncertain submissions are never retried.
queued and written describe transport only. Neither confirms a reply.`;

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && ['--version', '-v'].includes(args[0]))
    return console.log(JSON.parse(readFileSync(new URL('./package.json', import.meta.url))).version);
  if (!args.length || ['--help', '-h'].includes(args[0])) return console.log(help);
  const statusOnly = args[0] === 'status';
  if (statusOnly || args[0] === 'send') args.shift();
  const { values, tokens } = parseArgs({ args, tokens: true, options: {
    to: { type: 'string' },
    target: { type: 'string' }, threadId: { type: 'string' },
    message: { type: 'string' }, help: { type: 'boolean', short: 'h' }
  }});
  if (values.help) return console.log(help);
  const names = tokens.filter(t => t.kind === 'option').map(t => t.name);
  if (new Set(names).size !== names.length) throw Error('Duplicate option.');
  if (statusOnly) {
    if (values.message !== undefined) throw Error('Status does not accept --message.');
    return console.log(JSON.stringify(await readStatus(values)));
  }
  const { target, threadId, message } = prepareMessage(values, process.env);
  if (process.platform !== 'win32') throw Error('Only Windows is supported in this version.');
  const result = await sendMessage({ target, threadId, message });
  console.log(JSON.stringify({ target, threadId, ...result }));
}
main().catch(error => {
  console.error(error.code?.startsWith('ERR_PARSE_ARGS') ? 'Invalid arguments. See --help.' : error.message);
  process.exitCode = 1;
});
