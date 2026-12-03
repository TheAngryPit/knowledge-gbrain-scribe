import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  fakeBrain,
  makeWorld as makeWorldIn,
  useTempDirs,
  type Guest,
  type Handout,
  type Page,
  type World,
} from "./support/world.js";

const tempDirs = useTempDirs();
const makeWorld = (guest: Guest, brains: ReturnType<typeof fakeBrain>[]) =>
  makeWorldIn(tempDirs.make("gbrain-guests-"), brains, true, guest);

const CHECKPOINT = "Knowledge scribe checkpoint · Learn from GBrain";
const checkpointBody = async (world: World) => {
  const { hits } = await world.tool("knowledge_lookup", { query: CHECKPOINT });
  return (await world.tool("knowledge_record", { id: hits[0].id })).record.body;
};

const chat = "**User**: ship it\n```js\nlaunch();\n```\n**Assistant**: shipped é\n";
const pages = (): Page[] => [
  {
    slug: "conversations/c1",
    source_id: "conversations",
    type: "conversation",
    title: "Chat with Ann",
    content: chat,
    updated: "2026-11-01T10:00:00.100000Z",
    quoted: true,
  },
  {
    slug: "atoms/sqlite",
    type: "atom",
    title: "Use SQLite",
    content: [
      "---",
      "atom_type: decision",
      "date: 2026-03-01",
      'source_quote: "We will store state in SQLite."',
      "source_slug: notes/sync",
      "---",
      "# Use SQLite\n\nWe will store state in SQLite.\n",
    ].join("\n"),
    updated: "2026-11-01T10:00:01.000000Z",
  },
  { slug: "people/ann", type: "person", title: "Ann", content: "Ann leads launch.", updated: "2026-11-01T10:00:02.000000Z" },
  { slug: "gone/page", type: "note", content: "x", updated: "2026-11-01T10:00:03.000000Z" },
];

async function importAll(world: World, settings: Record<string, unknown>) {
  const seen: Handout[] = [];
  let result = await world.run({ start: "all", ...settings });
  for (let call = 0; call < 60 && !result.stop; call++) {
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    if (result.page) seen.push(result.page);
    result = await world.resume(
      result.page ? { claims: [{ text: `It says ${result.page.key}.`, lines: [result.page.lines[0]] }] } : {},
    );
  }
  return { result, seen };
}

const outcome = async (world: World, run: Awaited<ReturnType<typeof importAll>>) => ({
  stop: run.result.stop,
  report: run.result.report,
  totals: run.result.totals,
  brains: run.result.brains,
  handouts: run.seen,
  records: await world.records(),
  checkpoint: await checkpointBody(world),
});

describe("gbrain-import.js in each guest", () => {
  it.each(["codex", "codex-chat"] as const)("imports the same records and results in Code Mode and in Codex's exec (%s)", async (guest) => {
    const settings = { brains: ["gbrain-team"] };
    const codeMode = await makeWorld("code-mode", [fakeBrain("gbrain-team", pages())]);
    const codex = await makeWorld(guest, [fakeBrain("gbrain-team", pages())]);
    const expected = await outcome(codeMode, await importAll(codeMode, settings));
    const actual = await outcome(codex, await importAll(codex, settings));
    expect(expected.stop).toBe("done");
    expect(expected.records.length).toBeGreaterThan(3);
    expect(expected.checkpoint).toContain("Cursor gbrain-team: ");
    expect(actual).toEqual(expected);
  });

  it("names a dashed server by its real name in Codex once the checkpoint holds it", async () => {
    const codex = await makeWorld("codex", [fakeBrain("gbrain-team", pages())]);
    await importAll(codex, { brains: ["gbrain-team"] });
    const again = await codex.run({ start: "all" });
    expect(again.ok).toBe(true);
    expect(again.brains).toEqual([{ name: "gbrain-team", state: "read" }]);
    expect(await checkpointBody(codex)).not.toContain("gbrain_team");
  });

  it("reaches the brain through the guest's own tool names when the brains setting names it", async () => {
    const codex = await makeWorld("codex", [fakeBrain("gbrain-team", pages()), fakeBrain("gbrain", [])]);
    const result = await codex.run({ start: "all", brains: ["gbrain-team", "nobrain"] });
    expect(result.ok).toBe(true);
    expect(result.brains).toEqual([
      { name: "gbrain-team", state: "read" },
      { name: "nobrain", state: "skipped", why: "not connected, or it does not list list_pages and get_page" },
    ]);
  });
  it("hashes text as UTF-8 in Codex's exec, which has no TextEncoder", async () => {
    const codex = await makeWorld("codex", []);
    for (const text of ["", "plain", "é ü ß", "日本語", "emoji 🚀", "lone \ud800 surrogate"]) {
      expect(codex.sha256(text)).toBe(createHash("sha256").update(text).digest("hex"));
    }
  });

  const errorText = (body: unknown) => ({ isError: true, content: [{ type: "text", text: typeof body === "string" ? body : JSON.stringify(body) }] });

  it.each(["code-mode", "codex", "codex-chat"] as const)(
    "skips only a page GBrain says is not found, and retries any other failed read (%s)",
    async (guest) => {
      const world = await makeWorld(guest, [
        fakeBrain("gbrain-team", pages(), {
          get: {
            "people/ann": errorText({ error: "source_not_found", code: "source_not_found", message: "Source not found" }),
            "atoms/sqlite": errorText("tool get_page not found"),
          },
        }),
      ]);
      const result = await world.run({ start: "all", brains: ["gbrain-team"] });
      expect(result.error).toBeUndefined();
      expect(result.batch).toMatchObject({ skipped: 1, pending: 2 });
    },
  );

  it.each(["code-mode", "codex", "codex-chat"] as const)(
    "fails the listing, never finishes, when list_pages answers without a page list (%s)",
    async (guest) => {
      const world = await makeWorld(guest, [
        fakeBrain("gbrain-team", pages(), {
          list: { content: [{ type: "text", text: JSON.stringify({ code: "internal_error", fix: { next: "report" } }) }] },
        }),
      ]);
      const result = await world.run({ start: "all", brains: ["gbrain-team"] });
      expect(result.stop).toBeUndefined();
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).toContain("listing failed");
    },
  );
});
