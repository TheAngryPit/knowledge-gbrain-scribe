# Rules and what enforces them

The working rules for `gbrain-scribe`. A rule lives at the highest level that holds it: architecture first, then types, then a lint or CI check whose error names the fix, then a test. Prose is last.

Locally: `bun run typecheck && bun run lint && bun run test && bun run build && bun run validate`. `bun run pack` builds, runs `bun run check:pack` and writes the tarball.

## Rules

| # | Rule | Enforced by | Failed on |
|---|---|---|---|
| R1 | Start declares the automation from the page, as vanilla Knowledge does: `cron.add` (or `cron.update` of the one this conversation owns) with declaration key `knowledge:scribe:gbrain`, then a forced `cron.run`. Learn once is one `chat.send`. No agent turn ever creates the automation. | Architecture: `startScribe` in `src/scribe.ts` is the one owner. Tests: `test/page.test.ts`, "Keep learning declares one automation ...", "Start again keeps this conversation's automation ...", "replaces an automation an agent turn created ...", "Learn once sends the run prompt ..." | 2026-12-03, vanilla OpenClaw 2026.12.1: the page sent a setup prompt and the automations tool refused the agent's `add` ("Use an unused position from your original declaration ..."), so no automation was made. Red on 812f8bb |
| R2 | No `any`. Use `unknown` and narrow. | Lint: `typescript/no-explicit-any` (`.oxlintrc.json`) | 14 hits with R3 at a62ec9a..7deade3 |
| R3 | No type assertions (`as`). Narrow with a type guard or a schema. | Lint: `typescript/consistent-type-assertions`, `assertionStyle: never` | See R2 |
| R4 | Tests are type-checked like source. | `bun run typecheck` includes `test/` and `scripts/` | n/a |
| R5 | No comments, except legal headers, `prettier-ignore`, public API doc comments on exports, issue or RFC links and `External constraint:` notes. | Check: `scripts/no-comments.ts` (`bun run lint`), read with oxc | 5 comments at 7deade3 |
| R6 | The packed package must load: runtime entries point at built JavaScript. | Check: `scripts/check-pack.ts` (`bun run check:pack`, run by `bun run pack`) packs, extracts, finds every path the manifest and `package.json` reference, and imports the entry | `./src/index.ts` was not in the tarball at 7deade3 |
| R7 | Only the live build ships: `dist` is deleted before every build. | `bun run build` starts with `rm -rf dist` | Two control-ui hashes in `dist` at 7deade3 |
| R8 | Bun only: `bun.lock`, `bun run`, `bunx`, `bun pm pack`. | Convention; no `package-lock.json` in the tree | `package-lock.json` at 7deade3 |
| R9 | Action errors stay visible until the next action. | Test: "keeps the error of a refused action visible" | Cleared by the reload that follows an action |
| R10 | A `current` job's state follows its latest run's status line. | Test: "shows Failing when the latest run ... reports a failed status" | Run results were never read |
| R11 | Controls that call admin-scoped methods (`cron.add`, `cron.update`, `cron.remove`, `cron.run`) are gated on `canAdmin`, and the page says so. Learn once needs `canWrite` only. | Tests: "leaves Run now, Turn off and Pause off ...", "leaves Keep learning off for an operator without admin scope ..." | Run now and Turn off needed `operator.admin` but only checked `canWrite`; Start joined them when it began calling `cron.add` |
| R12 | `dispose()` releases events and timers without relying on the signal. | Test: "dispose unsubscribes events and stops polling" | Subscription stayed after `dispose()` |
| R13 | Start never does nothing silently: a disabled Knowledge plugin and a missing brain each show their fix and keep Start off. | Tests: "says Knowledge is off ...", "names the likely fix when no GBrain brain is found" | 2026-12-03: vanilla ships Knowledge disabled and `requiresPlugins` does not enable it |
| R14 | One import program, two guests. `gbrain-import.js` asks its sandbox for tools, brains, the skill's location, a shell and file writes only through `guestFor`, which tells OpenClaw Code Mode from Codex's exec by which globals exist. Brain names and `gbrain:` source keys are the same in both. | Architecture: `codeModeGuest` and `codexGuest` in `skills/knowledge-gbrain-ingest/scripts/gbrain-import.js` are the one owner. Tests: `test/gbrain-import-guests.test.ts`, "imports the same records and results in Code Mode and in Codex's exec", "names a dashed server by its real name in Codex ..." | 2026-12-03, vanilla OpenClaw 2026.12.1 with an OpenAI sign-in: the run lands in Codex's exec, which has no `catalog` or `skills`, so the import could not find a brain. Red on 2c981ff |
| R15 | The newest outcome wins: the page compares the latest `cron.runs` entry with the chat reply by time, and a run beats chat messages that carry no time. Paused shows it too. | Tests: "the newest outcome wins" (three cases) in `test/page.test.ts` | 2026-12-03, vanilla OpenClaw 2026.12.1: Status showed Failing with the first setup turn's reply while a newer scheduled run had finished with its own summary. Red on 19f6863 |
| R16 | Brain detection never depends on which session is newest: it merges `tools.effective` of the scribe conversation, `agent:<id>:main` and two recent sessions (at most 4 reads). | Tests: "finds the brain after a scheduled run ...", "finds the brain in the scribe conversation ...", "reads the scribe conversation, the main session and a few recent ones ..." | 2026-12-03: after every scheduled run the newest session was the run's child, with no MCP tools, and the page flipped to "Not connected yet". Red on 19f6863 |
| R17 | An MCP server that has not connected yet is pending, not missing: notices `mcp-not-yet-connected`, `mcp-not-yet-listed` and `mcp-stale-catalog` name the servers and say they connect on the agent's next turn, as core's MCP card does. | Tests: "says ... servers connect on the agent's next turn, and names them", "reports ... servers as pending, not missing" | 2026-12-03: after a Gateway restart `tools.effective` listed no MCP tools plus `mcp-not-yet-connected`, and the page said the agent had not run with a GBrain server. Red on 19f6863 |
| R18 | In Codex's exec the import finds a brain by `openclaw__<server>__list_pages`/`get_page` (scheduled runs) or `mcp__<server>__…` (chat), reads `load` as synchronous, and treats an error object answered as text as a failed call. | Fake guest: the Codex world in `test/support/world.ts` gives `openclaw__` names, string results, error-as-text and a synchronous `load`, as measured live. Tests: all three in `test/gbrain-import-guests.test.ts` | 2026-12-03, vanilla OpenClaw 2026.12.1, scheduled run on Codex: "none of the named GBrain brains (gbrain-team) is connected", then `.catch` of undefined from `load`. The old fake guest assumed `mcp__` names and an async `load`. Red on dc59fe4 |

## Exceptions

None.

## Seen once

- 2026-12-03: a test fake for the Control UI host needed the full `ControlUiHost`, which the SDK publishes no test double for. The page now takes a narrow `PageHost` slice (`src/control-ui.ts`) so the fake needs no assertion. If a second fake needs the full host, it gets a check.
