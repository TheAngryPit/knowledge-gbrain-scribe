import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  fakeBrain,
  makeWorld as makeWorldIn,
  sha,
  useTempDirs,
  uuidOf,
  type Batch,
  type BatchSource,
  type Handout,
  type Input,
  type Json,
  type Page,
  type World,
} from "./support/world.js";

const tempDirs = useTempDirs();
const makeWorld = (brains: ReturnType<typeof fakeBrain>[], sessionStore?: boolean) =>
  makeWorldIn(tempDirs.make("gbrain-import-"), brains, sessionStore);

const CHECKPOINT = "Knowledge scribe checkpoint · Learn from GBrain";
const checkpointPage = async (world: World) => {
  const { hits } = await world.tool("knowledge_lookup", { query: CHECKPOINT });
  return (await world.tool("knowledge_record", { id: hits[0].id })).record;
};
const checkpointOf = async (world: World) => (await checkpointPage(world)).body;
const pendingLines = async (world: World) =>
  (await checkpointOf(world)).split("\n").filter((line) => line.startsWith("Pending "));
const sourcePages = (world: World) => world.records({ kind: "page", type: "source" });
const claims = (world: World) => world.records({ kind: "claim" });
async function sourceOf(world: World, key: string) {
  const check = await world.tool("knowledge_source_check", {
    provider: "gbrain",
    key: `gbrain:${key}`,
    sha256: "0".repeat(64),
  });
  const id = check.receipt?.items[0].id;
  if (!id) return undefined;
  const found = await world.tool("knowledge_record", { id, includeEvidence: true });
  return { record: found.record, evidence: found.evidence ?? [] };
}
const isBatch = (input: Input): input is Batch => input.requestId !== undefined && input.items !== undefined;
const isSourced = (batch: Batch): batch is Batch & { source: BatchSource } => batch.source !== undefined;
const published = (world: World, key: "page" | "c0") =>
  world.log.flatMap(({ tool, input }) =>
    tool === "knowledge_publish_batch" && isBatch(input) && input.items[0]?.key === key ? [input] : [],
  );
const tools = (world: World) => world.log.map((entry) => entry.tool);
async function editBody(
  world: World,
  record: { id: string; revision: number; hash: string },
  start: number,
  end: number,
  text: string,
) {
  const status = await world.tool("knowledge_status", {});
  await world.tool("knowledge_edit_body", {
    requestId: randomUUID(),
    id: record.id,
    expectedVaultId: status.vault,
    expectedOntologyFingerprint: status.ontologyFingerprint,
    expectedRevision: record.revision,
    expectedHash: record.hash,
    start,
    end,
    replacement: text,
    reason: "Edited outside the import.",
  });
}

const chat = "**User**: ship it\n```js\nlaunch();\n```\n**Assistant**: shipped é\n";
const atomText = [
  "---",
  "atom_type: decision",
  "date: 2026-03-01",
  "concepts: [storage]",
  'source_quote: "We will store state in SQLite."',
  "source_slug: notes/sync",
  "---",
  "# Use SQLite\n\nWe will store state in SQLite.\n",
].join("\n");

const teamPages = (): Page[] => [
  {
    slug: "conversations/c1",
    source_id: "conversations",
    type: "conversation",
    title: "Chat with Ann",
    content: chat,
    updated: "2026-11-01T10:00:00.100000Z",
    quoted: true,
  },
  { slug: "atoms/sqlite", type: "atom", title: "Use SQLite", content: atomText, updated: "2026-11-01T10:00:01.000000Z" },
  {
    slug: "events/launch",
    type: "event",
    content: "---\ndate: 2026-05-02\n---\nLaunch day with [[people/ann|Ann]] — see [[conversations/c1]]",
    updated: "2026-11-01T10:00:02.000000Z",
  },
  { slug: "receipts/r1", type: "extract_receipt", content: "receipt", updated: "2026-11-01T10:00:03.000000Z" },
  { slug: "people/ann", type: "person", title: "Ann", content: "Ann leads launch.", updated: "2026-11-01T10:00:04.000000Z" },
  { slug: "gone/page", type: "note", content: "x", updated: "2026-11-01T10:00:05.000000Z" },
];
const userPages = (): Page[] => [
  {
    slug: "conversations/c1",
    source_id: "conversations",
    type: "conversation",
    title: "Chat with Ann",
    content: chat,
    updated: "2026-11-02T10:00:00.000000Z",
    quoted: true,
  },
  { slug: "notes/user-only", type: "note", title: "User only", content: "Only in the user brain.", updated: "2026-11-02T10:00:01.000000Z" },
];

const notes = (count: number): Page[] =>
  Array.from({ length: count }, (_, i) => ({
    slug: `notes/n${i}`,
    type: "note",
    content: `Note ${i}`,
    updated: `2026-11-01T10:00:0${i}.000000Z`,
  }));

async function work(
  world: World,
  first: Json,
  claimsFor = (page: Handout): Json[] => [{ text: `It says ${page.key}.`, lines: [page.lines[0]] }],
) {
  const seen: Handout[] = [];
  let result = await world.run(first);
  for (let call = 0; call < 60 && !result.stop; call++) {
    expect(result.ok).toBe(true);
    if (result.page) seen.push(result.page);
    result = await world.resume(result.page ? { claims: claimsFor(result.page) } : {});
  }
  return { result, seen };
}

describe("gbrain-import.js", () => {
  it("hashes like SHA-256", async () => {
    const world = await makeWorld([fakeBrain("gbrain", [])]);
    for (const input of ["", "abc", "a".repeat(55), "a".repeat(56), "a".repeat(63), "a".repeat(64), "a".repeat(65), "é".repeat(500), "x\n".repeat(4000)]) {
      expect(world.sha256(input)).toBe(sha(input));
    }
  });

  it("imports a batch as source pages and claims, and moves the cursor after verification", async () => {
    const team = fakeBrain("gbrain-team", teamPages());
    const world = await makeWorld([team, fakeBrain("gbrain-user", userPages())]);
    const result = await world.run({ share: 10, start: "all", brains: ["gbrain-team"] });

    expect(result).toMatchObject({
      ok: true,
      batch: { listed: 6, imported: 5, claims: 2, unchanged: 0, duplicates: 0, skipped: 1, pending: 0 },
      totals: { read: 6, imported: 5, claims: 2, skipped: 1, queued: 2 },
      remaining: { atLeast: 0, exact: true },
      errors: [],
    });
    expect(result.stop).toBeUndefined();
    expect(result.brains).toEqual([{ name: "gbrain-team", state: "read" }]);
    expect(result.page).toEqual({
      key: "gbrain-team/conversations/conversations/c1",
      title: "Chat with Ann",
      lines: [1, 6],
      of: 6,
      text: "1: **User**: ship it\n2: ```js\n3: launch();\n4: ```\n5: **Assistant**: shipped é",
    });
    expect(result.next).toContain("gbrainImport({ claims:");
    expect(await pendingLines(world)).toEqual([
      expect.stringMatching(/^Pending gbrain-team\/conversations\/conversations\/c1: enrich \S+ \(try 1\)$/),
      expect.stringMatching(/^Pending gbrain-team\/default\/people\/ann: enrich \S+ \(try 0\)$/),
    ]);

    const pages = published(world, "page").filter(isSourced);
    expect(pages).toHaveLength(5);
    expect(world.log.filter((entry) => entry.tool === "knowledge_publish_batch")).toHaveLength(5);
    expect(await sourcePages(world)).toHaveLength(5);
    const atom = pages.find((input) => input.source.key === "gbrain:gbrain-team/default/atoms/sqlite")!;
    expect(atom.requestId).toBe(uuidOf("publish", atom.source.key, atom.source.sha256));
    expect(atom.source.sha256).toBe(sha(atomText));
    const [page, claim] = atom.items;
    expect(page.input).toMatchObject({ type: "source", fields: { provider: "gbrain", source_key: atom.source.key } });
    expect(page.input).not.toHaveProperty("dependencies");
    expect(page.input.attachments?.[0]).toMatchObject({ sha256: sha(atomText) });
    expect(claim).toMatchObject({
      key: "claim",
      kind: "claim",
      input: {
        title: "Use SQLite",
        claim_kind: "decision",
        assertion_origin: "agent_inference",
        occurred_at: "2026-03-01",
        subject_hint: "storage",
        source_page: "@page",
        dependencies: ["@page"],
        evidence: [
          {
            sha256: sha(atomText),
            attribution: "gbrain:gbrain-team/default/notes/sync",
            quote: "We will store state in SQLite.",
          },
        ],
      },
    });
    expect(claim.input).not.toHaveProperty("entities");
    const atomPage = (await sourceOf(world, "gbrain-team/default/atoms/sqlite"))!;
    expect(atomPage.evidence[0].sha256).toBe(sha(atomText));
    expect(await claims(world)).toContainEqual(
      expect.objectContaining({
        claimKind: "decision",
        date: "2026-03-01",
        assertionOrigin: "agent_inference",
        source: expect.objectContaining({ id: atomPage.record.id }),
      }),
    );
    const event = pages.find((input) => input.source.key.endsWith("/events/launch"))!;
    const chatPage = (await sourceOf(world, "gbrain-team/conversations/conversations/c1"))!;
    expect(event.items[1].input.body).toBe(
      `Launch day with Ann (gbrain:gbrain-team/default/people/ann) — see [[${chatPage.record.id}|conversations/c1]]`,
    );
    expect(chatPage.evidence[0].sha256).toBe(sha(chat));
    expect(chatPage.evidence[0].excerpt).toBe(chat);

    const order = tools(world);
    expect(order.lastIndexOf("knowledge_verify")).toBeLessThan(order.indexOf("knowledge_edit_body"));
    expect(order.filter((tool) => tool === "knowledge_edit_body")).toHaveLength(1);
    expect(await checkpointOf(world)).toContain(
      "Start: all\nCursor gbrain-team: 2026-11-01T10:00:05.000000Z gone/page\nSources gbrain-team: conversations default\nPending ",
    );
    expect(team.calls.get[0]).toEqual({
      slug: "conversations/c1",
      source_id: "conversations",
      include_content: true,
      content_only: true,
    });
  });

  it("writes the claims a model answers with, cited to the lines it read, and hands out the next page", async () => {
    const world = await makeWorld([fakeBrain("gbrain-team", teamPages())]);
    const ann = await world.tool("knowledge_save_page", {
      requestId: randomUUID(),
      title: "Ann",
      type: "person",
      body: "Ann leads the launch.",
    });
    const first = await world.run({ share: 10, start: "all" });
    const key = "gbrain-team/conversations/conversations/c1";
    const sourcePage = (await sourceOf(world, key))!;
    const pageId = sourcePage.record.id;

    const second = await world.resume({
      claims: [
        { text: " Ann approved the launch. ", lines: [1, 5], kind: "decision", about: "Ann" },
        { text: "The launch runs from a script, see [[conversations/c1|the chat]].", lines: [3, 99], about: "Launch tooling" },
        { text: "  " },
        { text: "Something with no lines and an unknown kind.", kind: "rumour" },
      ],
    });
    expect(second.errors).toEqual([]);
    const batch = published(world, "c0")[0]!;
    expect(batch.items).toHaveLength(3);
    expect(batch.requestId).toBe(uuidOf("claims", key, pageId, "1", sha(JSON.stringify(batch.items))));
    const evidence = { path: sourcePage.evidence[0].path, sha256: sha(chat) };
    expect(batch.items.map((item: Json) => item.input)).toEqual([
      {
        title: "Ann approved the launch.",
        body: "Ann approved the launch.",
        claim_kind: "decision",
        assertion_origin: "source",
        attribution: `gbrain:${key}`,
        source_page: pageId,
        dependencies: [pageId],
        entities: [ann.id],
        evidence: [{ ...evidence, start_line: 1, end_line: 5, attribution: `gbrain:${key}` }],
      },
      expect.objectContaining({
        title: "The launch runs from a script, see the chat.",
        body: `The launch runs from a script, see [[${pageId}|the chat]].`,
        claim_kind: "fact",
        subject_hint: "Launch tooling",
        evidence: [{ ...evidence, start_line: 3, end_line: 3, attribution: `gbrain:${key}` }],
      }),
      expect.objectContaining({
        claim_kind: "fact",
        evidence: [{ ...evidence, start_line: 1, end_line: 6, attribution: `gbrain:${key}` }],
      }),
    ]);
    expect(batch.items[1].input).not.toHaveProperty("entities");
    const written = (await claims(world)).filter((claim) => claim.source?.id === pageId);
    expect(written.map((claim) => claim.text).toSorted()).toEqual([
      "Ann approved the launch.",
      "Something with no lines and an unknown kind.",
      `The launch runs from a script, see [[${pageId}|the chat]].`,
    ]);
    const verified = world.log.findLast((entry) => entry.tool === "knowledge_verify")!.input;
    expect(verified.records).toHaveLength(3);
    expect(verified.records?.[0]).toMatchObject({ source_page: pageId, expectedDependencies: [pageId] });
    expect(second.totals).toMatchObject({ enriched: 1, extracted: 3, nothing: 0, queued: 1 });
    expect(second.page?.key).toBe("gbrain-team/default/people/ann");
    expect(await pendingLines(world)).toEqual([expect.stringMatching(/people\/ann: enrich \S+ \(try 1\)$/)]);
    expect(first.page?.key).toBe(key);

    const last = await world.resume({ claims: [] });
    expect(last).toMatchObject({
      stop: "done",
      totals: { enriched: 1, nothing: 1, unenriched: 0, queued: 0, remaining: 0 },
      report:
        "GBrain pages read 6, imported 5, unchanged 0, duplicates 0, skipped 1, left pending 0; claims written 5, 2 of them from atoms and events; pages enriched 1, 1 had nothing to add, 0 left without claims; 0 pages remaining",
    });
    expect(last.page).toBeUndefined();
    expect(published(world, "c0")).toHaveLength(1);
    expect(await pendingLines(world)).toEqual([]);
  });

  it("spends the share on answered pages only, and imports nothing new while a page waits", async () => {
    const brain = fakeBrain("gbrain", notes(8));
    const world = await makeWorld([brain]);
    const first = await world.run({ share: 2, limit: 3, start: "all" });
    expect(first.batch).toMatchObject({ listed: 3, imported: 3 });
    expect(first.page?.key).toBe("gbrain/default/notes/n0");

    const again = await world.resume({ share: 0 });
    expect(again.stop).toBeUndefined();
    expect(again.page?.key).toBe("gbrain/default/notes/n0");
    expect(again.batch?.listed).toBe(0);
    expect(brain.calls.get).toHaveLength(3);

    const second = await world.resume({ claims: [{ text: "Note 0 exists.", lines: [1] }] });
    expect(second.page?.key).toBe("gbrain/default/notes/n1");
    expect(second.batch?.listed).toBe(0);
    const spent = await world.resume({ claims: [] });
    expect(spent).toMatchObject({
      stop: "share",
      totals: { read: 3, imported: 3, enriched: 1, nothing: 1, queued: 1, remaining: 5 },
      remaining: { atLeast: 5, exact: true },
    });
    expect(spent.report).toContain("; 6 pages remaining");
    expect(spent.page).toBeUndefined();
    expect(await world.resume({ share: 50, claims: [] })).toMatchObject({
      stop: "share",
      errors: ["These claims answer no page this run handed out, so they were not saved"],
    });
    expect(brain.calls.get).toHaveLength(3);

    const next = await world.run({ share: 2, limit: 3 });
    expect(next.page?.key).toBe("gbrain/default/notes/n2");
    expect(next.batch?.listed).toBe(0);
  });

  it("works through every page across calls, then stops by itself", async () => {
    const pages = notes(5);
    const world = await makeWorld([fakeBrain("gbrain", pages)]);
    const { result, seen } = await work(world, { share: 20, limit: 2, start: "all" });
    expect(result).toMatchObject({
      stop: "done",
      totals: { read: 5, imported: 5, enriched: 5, extracted: 5, queued: 0, pending: 0 },
    });
    expect(seen.map((page) => page.key)).toEqual(pages.map((page) => `gbrain/default/${page.slug}`));
    expect(await checkpointOf(world)).toBe(
      "Start: all\nCursor gbrain: 2026-11-01T10:00:04.000000Z notes/n4\nSources gbrain: default\n",
    );
    expect(await sourcePages(world)).toHaveLength(5);
    expect(await claims(world)).toHaveLength(5);
  });

  it("counts a page whose bytes did not change as unchanged, even after its source page was edited", async () => {
    const pages = notes(1);
    const world = await makeWorld([fakeBrain("gbrain", pages)]);
    await world.run({ share: 10, start: "all" });
    await world.resume({ claims: [] });
    const { record } = (await sourceOf(world, "gbrain/default/notes/n0"))!;
    await editBody(world, record, 0, 0, "Reviewed. ");
    pages[0] = { ...pages[0]!, updated: "2026-11-03T10:00:00.000000Z" };
    const again = await world.run({ share: 10 });
    expect(again).toMatchObject({
      batch: { listed: 1, imported: 0, unchanged: 1, pending: 0 },
      pending: [],
    });
    expect(await sourcePages(world)).toHaveLength(1);
    expect(await world.resume({})).toMatchObject({ stop: "done", pending: [] });
  });

  it("keeps a duplicate page of another brain out", async () => {
    const world = await makeWorld([fakeBrain("gbrain-team", teamPages()), fakeBrain("gbrain-user", userPages())]);
    const { result, seen } = await work(world, { share: 10, start: "all", limit: 6 });
    expect(result.brains?.map((entry) => entry.name)).toEqual(["gbrain-team", "gbrain-user"]);
    expect(seen.map((page) => page.key)).toEqual([
      "gbrain-team/conversations/conversations/c1",
      "gbrain-team/default/people/ann",
      "gbrain-user/default/notes/user-only",
    ]);
    expect(result).toMatchObject({ stop: "done", totals: { read: 8, imported: 6, duplicates: 1, enriched: 3 } });
    expect(await sourceOf(world, "gbrain-user/conversations/conversations/c1")).toBeUndefined();
    expect(await sourcePages(world)).toHaveLength(6);
  });

  it("publishes a changed page as a new source page that names the one it replaces", async () => {
    const pages = [
      { slug: "people/ann", type: "person", title: "Ann", content: "Ann leads launch.", updated: "2026-11-01T10:00:00.000000Z" },
    ];
    const world = await makeWorld([fakeBrain("gbrain", pages)]);
    await world.run({ share: 10, start: "all" });
    pages[0] = { ...pages[0]!, content: "Ann leads launch and the rollout.", updated: "2026-11-02T10:00:00.000000Z" };
    const second = await world.resume({ claims: [] });
    expect(second.batch).toMatchObject({ imported: 1 });
    expect(second.page).toMatchObject({ text: "1: Ann leads launch and the rollout." });
    const publish = published(world, "page").filter(isSourced).at(-1)!;
    expect(publish.expectedPreviousRequestId).toBe(uuidOf("publish", publish.source.key, sha("Ann leads launch.")));
    expect((await sourceOf(world, "gbrain/default/people/ann"))!.evidence[0].sha256).toBe(
      sha("Ann leads launch and the rollout."),
    );
  });

  it("joins a page read in windows, quoted, to its original bytes", async () => {
    const content = "A line of the chat.\n".repeat(40) + "```\nblock\n```\nend é\n";
    const brain = fakeBrain("gbrain", [
      {
        slug: "conversations/big",
        source_id: "conversations",
        type: "conversation",
        title: "Big chat",
        content,
        updated: "2026-11-01T10:00:00.000000Z",
        quoted: true,
        windows: 4,
      },
    ]);
    const world = await makeWorld([brain]);
    const result = await world.run({ share: 10, start: "all" });
    expect(result.pending).toEqual([]);
    expect(result.batch).toMatchObject({ imported: 1, pending: 0 });
    expect((await sourceOf(world, "gbrain/conversations/conversations/big"))!.evidence[0].sha256).toBe(sha(content));
    expect(result.page?.text.replace(/^\d+: /gm, "") + "\n").toBe(content);
    const size = Math.ceil(Buffer.byteLength(content) / 4);
    expect(brain.calls.get.map((args) => args.cursor ?? "first")).toEqual([
      "first",
      "first",
      String(size),
      String(2 * size),
      String(3 * size),
    ]);
  });

  it("names the brains it could not read and fails with the reason when none is left", async () => {
    const world = await makeWorld([fakeBrain("gbrain-team", teamPages())]);
    const some = await world.run({ share: 10, start: "all", brains: ["gbrain-team", "gbrain-away"], limit: 1 });
    expect(some.brains).toEqual([
      { name: "gbrain-team", state: "read" },
      { name: "gbrain-away", state: "skipped", why: "not connected, or it does not list list_pages and get_page" },
    ]);
    expect(some.report).toMatch(
      /; brains skipped: gbrain-away \(not connected, or it does not list list_pages and get_page\)$/,
    );
    expect(await world.run({ share: 10, brains: ["gbrain-away"] })).toEqual({
      ok: false,
      failed: "none of the named GBrain brains (gbrain-away) is connected and lists list_pages and get_page",
    });
    expect(await (await makeWorld([])).run({ share: 10, start: "all" })).toMatchObject({
      ok: false,
      failed: expect.stringContaining("no connected GBrain MCP server lists list_pages"),
    });
    expect(await (await makeWorld([fakeBrain("gbrain", [])])).run({ share: 10 })).toMatchObject({
      ok: false,
      error: expect.stringContaining("no checkpoint page yet"),
    });
    expect(await (await makeWorld([fakeBrain("gbrain", [])], false)).run({ share: 10, start: "all" })).toEqual({
      ok: false,
      failed: "the GBrain import needs Code Mode's session store (load and store)",
    });
  });
});
