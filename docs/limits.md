# Limits

What Learn from GBrain does not do, or does in a way you might not expect.

- Results of `current`-target runs live in child sessions. The page reads the latest run's `Scribe status:` line (its summary, else its transcript through `cron.history`), the conversation's own last status line and the job's scheduler state. The newer of the run (by when it finished) and the chat reply wins; a run beats chat messages without a time. With no automation, only a Learn once turn sets the state, so an old setup reply never does; with one, a Learn once reply never does: Learn once still runs, but the page keeps showing the automation, and the once result is only in the scribe conversation.
- A brain is found in the scribe conversation, the agent's main session or its newest sessions (at most four reads). On the Codex runtime the Gateway never lists MCP tools, only servers that have not connected yet; the page offers those as brains the first run checks, ticking the ones named like GBrain.
- Start names the ticked brains in the run, every time, so a brain connected later needs Start again.
- `activation.onStartup` is written by `openclaw plugins build` (true for the tool-plugin entry); setting it false by hand makes the generated-metadata check fail.
- The packed package ships `src/` because `plugins validate` resolves `openclaw.controlUi` to its source file.
- Right after Start the page shows Starting until the automation has run, or, for Learn once, until the conversation holds the sent turn and its status line.
- The Knowledge-off line reads `plugins.list` (`operator.read`). If that read fails or has no `knowledge` row, the page shows no line and does not block Start.
- Verified live on vanilla OpenClaw 2026.12.1 (Codex runtime, synthetic brain over HTTP): Start, Pause, Resume, Run now, Turn off, a full import and the 1h idle check.
