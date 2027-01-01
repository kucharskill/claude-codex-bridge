# Claude Codex Send

Send a message to an existing Codex Desktop or Claude Desktop Code conversation on Windows. Replace `<UUID>` with the Codex thread ID.

```powershell
npx -y --prefer-online claude-codex-send@latest send --target codex --threadId "<UUID>" --message "Review the latest changes."
```

If Codex accepts the message, the command prints one JSON line.

```json
{"target":"codex","threadId":"<UUID>","status":"queued"}
```

## Check activity without waking a chat

```powershell
npx -y --prefer-online claude-codex-send@latest status --to "codex://threads/<UUID>"
npx -y --prefer-online claude-codex-send@latest status --to "claude-code://sessions/<UUID>"
```

The command returns one JSON line with the target, thread ID, status and an `estimated` flag. It never sends a message or opens the chat.

- Codex estimates activity from the latest local turn. `busy` means a turn appears to be running. `waiting` indicates an outstanding request for user input. `idle` means the previous turn ended or was canceled. An unloaded chat can also appear idle.
- Claude reports `busy`, `waiting` or `idle` from its running Desktop session. A known chat without a registered process appears as `sleeping`.
- `unknown` includes a reason. Examples include missing or compressed history, an unfinished Codex turn with no activity for ten minutes, or a spare Claude process. A status check cannot confirm delivery.

## Send to Claude

Use the local Claude Code session UUID from the Code tab. The Desktop identifier starting with `local_` will not work.

```powershell
bunx claude-codex-send@latest send --target claude --threadId "<UUID>" --message "Check the proposed change."
```

The same options work with either launcher. Use `--help` for syntax or `--version` to print the installed version.

## Requirements and delivery

- Use Windows and Node.js 22 or later. Run the command under the same Windows account as the destination app.
- Codex needs a CLI that supports `codex queue`. The bridge asks Codex to resume the thread after queueing. If the CLI lacks `--resume` or reports a resume failure, the bridge opens the thread without sending again. Earlier queued messages may run first, including requests you later corrected.
- For a queued message, `wake: "requested"` means the bridge asked Windows to open the chat. If you see `wake: "failed"`, open the thread manually. Do not resend. Only an explicit queue-unavailable rejection allows a retry.
- Claude needs cross-session messaging. If the inbox is offline, the bridge opens the matching local Code chat and waits for its inbox. If the process stays marked `spare`, the bridge stops before writing.
- Opening a chat may bring Desktop to the foreground. The bridge waits up to five seconds for startup. It prints only the final result and never retries when delivery is uncertain.
- `queued` means Codex accepted the message into its queue. `written` means the bridge wrote it to the Claude inbox. Neither status confirms a reply. Check the conversation before retrying a failed or uncertain send.

Only send instructions you trust. A message can start a model turn with the target conversation's permissions. Avoid secrets in command-line arguments because they can appear in shell history or process listings.
