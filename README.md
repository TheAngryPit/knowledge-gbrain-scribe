# Learn from GBrain

An OpenClaw plugin (`gbrain-scribe`) that teaches an agent's Knowledge from the pages of its GBrain brains, once or as they change.

It ships two things:

- The `knowledge-gbrain-ingest` agent skill (`skills/`), loaded through the manifest.
- A Control UI page and sidebar entry. Pick an agent, see which GBrain brains it reaches, and start Learn from GBrain once or as keep-learning. The page then shows the state (not started, starting, on, paused, failing) and offers pause/resume, run now, turn off and start again.

The page never schedules anything itself. It opens a conversation named "Scribe · Learn from GBrain" and sends a setup prompt. The agent adds the automation with its own automations tool (declaration key `knowledge:scribe:gbrain`, session target `current`, idle pacing 1h).

## Requirements

- OpenClaw 2026.12.1 or later.
- The bundled Knowledge plugin enabled. The skill scripts call its `knowledge_*` tools.
- At least one MCP server whose tools include `list_pages` and `get_page`. A brain only shows up after the agent has run a session that connected it.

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

`bun run pack` builds `dist/` and writes the tarball for ClawHub with `bun pm pack`. Check a tarball by extracting it and running `bunx openclaw plugins validate --root <extracted package>`.

Installing is a separate step and is not part of this repo's checks: `openclaw plugins install .`

## Layout

- `src/index.ts`: backend entry, bundled to `dist/index.js`. It registers no tools; `plugins build` requires a tool-plugin entry.
- `assets/icon.png`: the plugin icon.
- `RULES.md`: each rule and what enforces it.
- `src/control-ui.ts`, `src/control-ui.css`: the page.
- `src/scribe.ts`: Gateway reads and writes, and state derivation.
- `src/prompts.ts`: the setup prompt and shared constants.
- `skills/knowledge-gbrain-ingest/`: the skill and its scripts.
- `test/`: vitest suites. The skill scripts run against an in-memory fake Knowledge vault.

## Limits

- Results of `current`-target runs live in child sessions. The page reads the latest run's `Scribe status:` line (its summary, else its transcript through `cron.history`), the conversation's own last status line and the job's scheduler state.
- `activation.onStartup` is written by `openclaw plugins build` (true for the tool-plugin entry); setting it false by hand makes the generated-metadata check fail.
- The packed package ships `src/` because `plugins validate` resolves `openclaw.controlUi` to its source file.
- Right after Start again the page shows Starting until the conversation holds the new setup turn and its status line.
- The page does not force the first run. The scheduler's every-minute cron starts it.
- Not verified here: rendering in a live Control UI, and a real Gateway and agent run.
