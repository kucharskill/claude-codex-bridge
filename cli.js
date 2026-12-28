#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { sendCodex } from './src/codex.js';
import { sendClaude } from './src/claude.js';

const help = `Send a message to an existing conversation on Windows.

Usage: claude-codex-send send --target codex|claude --threadId UUID --message "Text"

Use the Codex thread UUID or Claude Code session UUID.
queued and written describe transport only. Neither confirms a reply.`;

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && ['--version', '-v'].includes(args[0]))
    return console.log(JSON.parse(readFileSync(new URL('./package.json', import.meta.url))).version);
  if (!args.length || ['--help', '-h'].includes(args[0])) return console.log(help);
  if (args.shift() !== 'send') throw Error('Expected send. See --help.');
  const { values, tokens } = parseArgs({ args, tokens: true, options: {
    target: { type: 'string' }, threadId: { type: 'string' },
    message: { type: 'string' }, help: { type: 'boolean', short: 'h' }
  }});
  if (values.help) return console.log(help);
  const names = tokens.filter(t => t.kind === 'option').map(t => t.name);
  if (new Set(names).size !== names.length) throw Error('Duplicate option.');
  const { target, message } = values;
  if (!['codex', 'claude'].includes(target)) throw Error('Expected --target codex or claude.');
  const threadId = values.threadId?.toLowerCase();
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(threadId))
    throw Error('Expected a UUID for --threadId.');
  if (!message?.trim()) throw Error('Expected a nonempty --message.');
  if (process.platform !== 'win32') throw Error('Only Windows is supported in this version.');
  const status = await (target === 'codex' ? sendCodex : sendClaude)(threadId, message);
  console.log(JSON.stringify({ target, threadId, status }));
}
main().catch(error => {
  console.error(error.code?.startsWith('ERR_PARSE_ARGS') ? 'Invalid arguments. See --help.' : error.message);
  process.exitCode = 1;
});
