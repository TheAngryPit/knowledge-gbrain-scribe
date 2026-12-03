# Learn from GBrain

An OpenClaw plugin (`gbrain-scribe`) that teaches an agent's Knowledge from the pages of its GBrain brains, once or as they change.

It ships two things:

- The `knowledge-gbrain-ingest` agent skill (`skills/`), loaded through the manifest.
- A Control UI page and sidebar entry. Pick an agent, see which GBrain brains it reaches, and start Learn from GBrain once or as keep-learning. The page then shows the state (not started, starting, on, paused, failing) and offers pause/resume, run now, turn off and start again.

Start works the way the bundled Knowledge scribes do. It opens (or reuses) a conversation named "Scribe · Learn from GBrain", then:

- Keep learning declares one automation from the page (`cron.add`, declaration key `knowledge:scribe:gbrain`, session target `current`, the conversation as session key) and runs it now (`cron.run`). Start again updates that automation in place and removes any other with the same key. The run prompt tells the agent to ask for its next check in 1h when no page is left.
- Learn once sends the run prompt into the conversation with `chat.send`. No automation.

Keep learning, Pause, Run now and Turn off call admin-scoped methods, so they need the `operator.admin` scope. Learn once needs write access only.

## Requirements

- OpenClaw 2026.12.1 or later.
- The bundled Knowledge plugin enabled. Vanilla OpenClaw ships it disabled: run `openclaw plugins enable knowledge`, then restart the Gateway. The page shows a line and keeps Start off while the plugin inventory (`plugins.list`) reports it disabled. The skill scripts call its `knowledge_*` tools.
- A JavaScript exec the import program can run in: OpenClaw's Code Mode, or Codex's own exec (the default with an OpenAI sign-in). The program tells them apart by their globals. In Codex it also needs a shell tool (`exec_command`) for its page reader.
- At least one MCP server whose tools include `list_pages` and `get_page`. A brain only shows up after the agent has run a session that connected it. If none shows, GBrain must list `list_pages` and `get_page` to OpenClaw: serve it over HTTP (`gbrain serve --http ... --advertise full`) or, over stdio, with `--advertise full` and only one client of a PGLite brain.

## Commands

```sh
bun install
bun run typecheck
bun run lint
bun run test
bun run build
bun run validate
bun run pack
```

`bun run pack` builds `dist/`, runs `bun run check:pack` (every referenced file is in the tarball and its entry loads), then writes the tarball for ClawHub with `bun pm pack`.

Installing is a separate step and is not part of this repo's checks: `openclaw plugins install .`

## Layout

- `src/index.ts`: backend entry, bundled to `dist/index.js`. It registers no tools; `plugins build` requires a tool-plugin entry.
- `assets/icon.png`: the plugin icon.
- `RULES.md`: each rule and what enforces it.
- `src/control-ui.ts`, `src/control-ui.css`: the page.
- `src/scribe.ts`: Gateway reads and writes, and state derivation.
- `src/prompts.ts`: the run prompt and shared constants.
- `skills/knowledge-gbrain-ingest/`: the skill and its scripts.
- `test/`: vitest suites. The skill scripts run against an in-memory fake Knowledge vault.

## Limits

- Results of `current`-target runs live in child sessions. The page reads the latest run's `Scribe status:` line (its summary, else its transcript through `cron.history`), the conversation's own last status line and the job's scheduler state. The newer of the run (by when it finished) and the chat reply wins; a run beats chat messages without a time. With no automation, only a Learn once turn sets the state, so an old setup reply never does; with one, a Learn once reply never does: Learn once still runs, but the page keeps showing the automation, and the once result is only in the scribe conversation.
- A brain is found in the scribe conversation, the agent's main session or its newest sessions (at most four reads). On the Codex runtime the Gateway never lists MCP tools, only servers that have not connected yet; the page offers those as brains the first run checks, ticking the ones named like GBrain.
- Start names the ticked brains in the run, every time, so a brain connected later needs Start again.
- `activation.onStartup` is written by `openclaw plugins build` (true for the tool-plugin entry); setting it false by hand makes the generated-metadata check fail.
- The packed package ships `src/` because `plugins validate` resolves `openclaw.controlUi` to its source file.
- Right after Start the page shows Starting until the automation has run, or, for Learn once, until the conversation holds the sent turn and its status line.
- The Knowledge-off line reads `plugins.list` (`operator.read`). If that read fails or has no `knowledge` row, the page shows no line and does not block Start.
- Verified live on vanilla OpenClaw 2026.12.1 (Codex runtime, synthetic brain over HTTP): Start, Pause, Resume, Run now, Turn off, a full import and the 1h idle check.
