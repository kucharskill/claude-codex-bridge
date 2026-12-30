# Claude Codex Send

Send a message to an existing Codex Desktop or Claude Desktop Code conversation on Windows. Replace `<UUID>` with the Codex thread ID.

```powershell
npx -y --prefer-online claude-codex-send@latest send --target codex --threadId "<UUID>" --message "Review the latest changes."
```

If Codex accepts the message, the command prints one JSON line.

```json
{"target":"codex","threadId":"<UUID>","status":"queued"}
```

## Send to Claude

Use the local Claude Code session UUID from the Code tab. The Desktop identifier starting with `local_` will not work.

```powershell
bunx claude-codex-send@latest send --target claude --threadId "<UUID>" --message "Check the proposed change."
```

The same options work with either launcher. Use `--help` for syntax or `--version` to print the installed version.

## Requirements and delivery

- Use Windows and Node.js 22 or later. Run the command under the same Windows account as the destination app.
- Codex needs a CLI that supports `codex queue`. If the server explicitly reports that its message queue is unavailable, the bridge opens the thread and retries once.
- Claude needs cross-session messaging. If the inbox is offline, the bridge opens the matching local Code chat, waits for its inbox and retries once. A session marked `spare` may accept a write without recording the message.
- Opening a chat may bring Desktop to the foreground. The bridge waits up to five seconds for startup. It prints only the final result and never retries when delivery is uncertain.
- `queued` means Codex accepted the message into its queue. `written` means the bridge wrote it to the Claude inbox. Neither status confirms a reply. Check the conversation before retrying a failed or uncertain send.

Only send instructions you trust. A message can start a model turn with the target conversation's permissions. Avoid secrets in command-line arguments because they can appear in shell history or process listings.
