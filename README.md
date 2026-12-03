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
npm install
npm run typecheck
npm test
npm run build
npm run validate
```

Installing is a separate step and is not part of this repo's checks: `openclaw plugins install .`

## Layout

- `src/index.ts`: backend entry. It registers no tools; `plugins build` requires a tool-plugin entry.
- `src/control-ui.ts`, `src/control-ui.css`: the page.
- `src/scribe.ts`: Gateway reads and writes, and state derivation.
- `src/prompts.ts`: the setup prompt and shared constants.
- `skills/knowledge-gbrain-ingest/`: the skill and its scripts.
- `test/`: vitest suites. The skill scripts run against an in-memory fake Knowledge vault.

## Limits

- Results of `current`-target runs live in child sessions. The page reads the conversation's last `Scribe status:` line plus the job's scheduler state, not each run's own result.
- The page does not force the first run. The scheduler's every-minute cron starts it.
- Not verified here: rendering in a live Control UI, and a real Gateway and agent run.
