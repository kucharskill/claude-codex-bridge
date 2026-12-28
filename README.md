# claude-codex-bridge

Send a message to an existing Codex Desktop or Claude Desktop Code conversation on Windows. The local preview requires Node.js 22 or newer. Install the local archive in a test directory, then run either command.

```powershell
npm install --no-save ./claude-codex-bridge-0.1.0.tgz
npx --no-install claude-codex-bridge send --target codex --threadId "<UUID>" --message "Check the latest changes."
bunx --no-install claude-codex-bridge send --target claude --threadId "<UUID>" --message "Review the proposed change."
```

Replace `<UUID>` with the Codex thread ID or the Claude Code session ID. Keep the target conversation loaded. Claude requires a running local Code session with cross-session messaging enabled. The Desktop identifier starting with `local_` will not work.

A successful command prints a JSON object with `target`, `threadId` and `status`.

- `queued` means Codex accepted the message into its queue.
- `written` means the bridge wrote a message to Claude's local pipe.

Neither status confirms that the model started a turn or replied. A Claude session marked `spare` may accept a write without recording the message. Check the conversation before retrying.

The bridge looks for a compatible Codex CLI even when it is missing from PATH. It caches the executable path under `%TEMP%\claude-codex-bridge`. It never changes your system PATH. Claude session details are resolved on each send. Command-line text can appear in shell history and process listings. Keep secrets out of messages.
