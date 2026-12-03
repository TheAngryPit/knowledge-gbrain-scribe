import { describe, expect, it } from "vitest";
import { SCRIBE_LABEL, runPrompt, type Setup } from "../src/prompts.js";
import {
  deriveState,
  findBrains,
  findKnowledge,
  loadScribe,
  runNow,
  setPaused,
  startScribe,
  statusFromText,
  turnOff,
  type ScribeHost,
  type ScribeJob,
} from "../src/scribe.js";

type Handler = (params: Record<string, unknown>) => unknown;

function fakeHost(handlers: Record<string, Handler>, created: string | null = "agent:main:scribe") {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const creates: Record<string, unknown>[] = [];
  function request<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  async function request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    calls.push({ method, params });
    const handler = handlers[method];
    if (!handler) throw new Error(`unexpected ${method}`);
    return handler(params);
  }
  const host: ScribeHost = {
    request,
    sessions: {
      create: async (params) => {
        creates.push(params);
        return created;
      },
    },
  };
  return { host, calls, creates };
}

const mcpTool = (mcpServer: string, mcpToolName: string, source = "mcp") => ({ source, mcpServer, mcpToolName });
const effective = (tools: ReturnType<typeof mcpTool>[], notices: { id: string }[] = []) => ({
  groups: [{ tools }],
  notices,
});
const brainTools = (server: string) => [mcpTool(server, "list_pages"), mcpTool(server, "get_page"), mcpTool(server, "search")];

describe("findBrains", () => {
  const session = { sessions: [{ key: "agent:main:latest" }] };

  it("lists the servers that have both list_pages and get_page, sorted, and no other", async () => {
    const { host, calls } = fakeHost({
      "sessions.list": () => session,
      "tools.effective": () =>
        effective([
          ...brainTools("gbrain-user"),
          ...brainTools("gbrain-team"),
          mcpTool("half", "list_pages"),
          mcpTool("memory-only", "search"),
          mcpTool("gbrain-fake", "list_pages", "builtin"),
          mcpTool("gbrain-fake", "get_page", "builtin"),
        ]),
    });
    expect(await findBrains(host, "main")).toEqual({ known: true, names: ["gbrain-team", "gbrain-user"] });
    expect(calls.map((call) => call.method)).toEqual(["sessions.list", "tools.effective", "tools.effective"]);
  });

  it("reads the scribe conversation, the main session and a few recent ones, once each, and merges their servers", async () => {
    const byKey: Record<string, ReturnType<typeof effective>> = {
      "agent:main:scribe": effective([mcpTool("brain-a", "list_pages")]),
      "agent:main:main": effective([mcpTool("brain-a", "get_page"), mcpTool("brain-b", "list_pages")]),
      "agent:main:r3": effective([mcpTool("brain-b", "get_page")]),
    };
    const { host, calls } = fakeHost({
      "sessions.list": () => ({
        sessions: [{ key: "agent:main:r1" }, { key: "agent:main:main" }, { key: "agent:main:r2" }, { key: "agent:main:r3" }],
      }),
      "tools.effective": (params) => byKey[String(params.sessionKey)] ?? effective([]),
    });
    expect(await findBrains(host, "main", "agent:main:scribe")).toEqual({ known: true, names: ["brain-a"] });
    const keys = calls.filter((call) => call.method === "tools.effective").map((call) => call.params.sessionKey);
    expect(keys).toEqual(["agent:main:scribe", "agent:main:main", "agent:main:r1", "agent:main:r2"]);
  });

  it("finds the brain when the newest session is a scheduled run's child that holds no MCP tools", async () => {
    const { host } = fakeHost({
      "sessions.list": () => ({ sessions: [{ key: "agent:main:cron:j:run:r" }] }),
      "tools.effective": (params) =>
        params.sessionKey === "agent:main:main" ? effective(brainTools("brain-a")) : effective([]),
    });
    expect(await findBrains(host, "main")).toEqual({ known: true, names: ["brain-a"] });
  });

  it.each(["mcp-not-yet-connected", "mcp-not-yet-listed", "mcp-stale-catalog"])(
    "reports %s servers as pending, not missing",
    async (id) => {
      const { host } = fakeHost({
        "sessions.list": () => session,
        "tools.effective": () => ({ groups: [], notices: [{ id, servers: ["gbrain-pit"] }] }),
      });
      expect(await findBrains(host, "main")).toEqual({ known: true, names: ["gbrain-pit"], unconfirmed: true });
    },
  );

  it("is known and empty when the agent's tools hold no brain", async () => {
    const { host } = fakeHost({
      "sessions.list": () => session,
      "tools.effective": () => effective([mcpTool("memory-only", "search")]),
    });
    expect(await findBrains(host, "main")).toEqual({ known: true, names: [] });
  });

  it("is unknown without a session, when the tools cannot be read, or while servers are not yet connected", async () => {
    const none = fakeHost({ "sessions.list": () => ({ sessions: [] }) });
    expect(await findBrains(none.host, "main")).toEqual({ known: false });
    const broken = fakeHost({
      "sessions.list": () => session,
      "tools.effective": () => {
        throw new Error("offline");
      },
    });
    expect(await findBrains(broken.host, "main")).toEqual({ known: false });
    const waiting = fakeHost({
      "sessions.list": () => session,
      "tools.effective": () => effective([], [{ id: "mcp-not-yet-connected" }]),
    });
    expect(await findBrains(waiting.host, "main")).toEqual({ known: false, pending: [] });
  });
});

describe("statusFromText", () => {
  it("reads the last status line, ignoring emphasis", () => {
    expect(statusFromText("done.\n**Scribe status: on — 3 pages read**")).toEqual({
      state: "on",
      summary: "3 pages read",
    });
    expect(statusFromText("Scribe status: needs attention - no access")).toEqual({
      state: "needs-attention",
      summary: "no access",
    });
    expect(statusFromText("Scribe status: on — a\nScribe status: failed — b")).toEqual({
      state: "failed",
      summary: "b",
    });
    expect(statusFromText("no status here")).toBeUndefined();
  });
});

const job = (state: ScribeJob["state"] = {}, extra: Partial<ScribeJob> = {}): ScribeJob => ({
  id: "job-1",
  enabled: true,
  configRevision: "rev-9",
  sessionTarget: "current",
  sessionKey: "agent:main:scribe",
  state,
  ...extra,
});
const session = { key: "agent:main:scribe", displayName: SCRIBE_LABEL, status: "done" };

describe("deriveState", () => {
  it("is not started without a conversation, or when the setup was never sent", () => {
    expect(deriveState({ setupSent: false })).toBe("not-started");
    expect(deriveState({ session, setupSent: false })).toBe("not-started");
  });

  it("is starting while the setup turn runs, and failing once it ended without a status line", () => {
    expect(deriveState({ session: { ...session, status: "running" }, setupSent: true })).toBe("starting");
    for (const status of ["done", "failed", "interrupted", "killed", "timeout"]) {
      expect(deriveState({ session: { ...session, status }, setupSent: true })).toBe("failing");
    }
  });

  it("follows the automation: on, paused, failing", () => {
    const on = { state: "on" as const, summary: "" };
    expect(deriveState({ session, job: job(), status: on, setupSent: true })).toBe("on");
    expect(deriveState({ session, job: job({}, { enabled: false }), status: on, setupSent: true })).toBe("paused");
    expect(deriveState({ session, job: job({ consecutiveErrors: 1 }), status: on, setupSent: true })).toBe("failing");
    expect(deriveState({ session, job: job({ lastRunStatus: "error" }), status: on, setupSent: true })).toBe("failing");
    expect(deriveState({ session, job: job({ autoDisabled: { reason: "x" } }), status: on, setupSent: true })).toBe("failing");
    expect(deriveState({ session, job: job(), status: { state: "failed", summary: "" }, setupSent: true })).toBe("failing");
  });

  it("finishes a one-time run as done, and a failed one as failing", () => {
    expect(deriveState({ session, status: { state: "done", summary: "" }, setupSent: true })).toBe("done");
    expect(deriveState({ session, status: { state: "failed", summary: "" }, setupSent: true })).toBe("failing");
  });
});

describe("loadScribe", () => {
  const user = (text: string) => ({ role: "user", content: text });
  const assistant = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
  const handlers = (rows: { sessions?: unknown[]; jobs?: unknown[]; messages?: unknown[] }) => ({
    "cron.list": () => ({ jobs: rows.jobs ?? [] }),
    "sessions.list": () => ({ sessions: rows.sessions ?? [] }),
    "sessions.describe": () => ({ session }),
    "chat.history": () => ({ messages: rows.messages ?? [] }),
  });

  it("is not started when the agent has no scribe conversation or automation", async () => {
    const { host } = fakeHost(handlers({}));
    expect(await loadScribe(host, "main")).toEqual({ state: "not-started" });
  });

  it("asks for the automations of its declaration key only and pairs them with their conversation", async () => {
    const { host, calls } = fakeHost(
      handlers({
        jobs: [
          { ...job(), declarationKey: "knowledge:scribe:gbrain" },
          { ...job(), id: "other", declarationKey: "knowledge:scribe:slack" },
        ],
        messages: [user("setup"), assistant("Scribe status: on — scheduled")],
      }),
    );
    const view = await loadScribe(host, "main");
    expect(view.state).toBe("on");
    expect(view.job?.id).toBe("job-1");
    expect(view.status).toEqual({ state: "on", summary: "scheduled" });
    expect(calls.find((call) => call.method === "cron.list")?.params).toMatchObject({
      agentId: "main",
      includeDisabled: true,
      limit: 200,
    });
    expect(calls.find((call) => call.method === "sessions.describe")?.params).toEqual({ key: "agent:main:scribe" });
  });

  const onceRun = runPrompt({ mode: "once", since: "30d", timezone: "Europe/Lisbon" });

  it("is failing, not starting, when a Learn once turn ended without a status line (openclaw/openclaw#208243)", async () => {
    const { host } = fakeHost(
      handlers({
        sessions: [session],
        messages: [user(onceRun), assistant("I could not do that.")],
      }),
    );
    expect(await loadScribe(host, "main")).toMatchObject({ state: "failing" });
  });

  it("keeps showing the automation's last run after a Learn once turn sent since", async () => {
    const { host } = fakeHost({
      ...handlers({
        jobs: [{ ...job({ lastRunAtMs: 900, lastRunStatus: "ok" }), declarationKey: "knowledge:scribe:gbrain" }],
        messages: [{ ...user(onceRun), timestamp: 2000 }],
      }),
      "cron.runs": () => ({ entries: [{ ts: 1000, runId: "r1", summary: "Scribe status: failed — the store is locked" }] }),
    });
    const view = await loadScribe(host, "main");
    expect(view.status).toEqual({ state: "failed", summary: "the store is locked" });
    expect(view.state).toBe("failing");
  });

  it("follows a new automation's first run, not a failed Learn once turn sent before it", async () => {
    const { host } = fakeHost(
      handlers({
        jobs: [{ ...job({ runningAtMs: 1 }), declarationKey: "knowledge:scribe:gbrain" }],
        messages: [user(onceRun), assistant("Scribe status: failed — knowledge was off")],
      }),
    );
    const view = await loadScribe(host, "main");
    expect(view.state).toBe("starting");
    expect(view.status).toBeUndefined();
  });

  it("is not started once its automation is gone, whatever an older setup turn in the conversation said", async () => {
    const { host } = fakeHost(
      handlers({
        sessions: [session],
        messages: [user("Set up the Knowledge scribe"), assistant("Scribe status: failed — planned slot binding was missing")],
      }),
    );
    expect(await loadScribe(host, "main")).toMatchObject({ state: "not-started" });
  });

  it("is starting while its setup turn is still running, and ignores a status line older than the last message sent", async () => {
    const running = { ...session, status: "running" };
    const starting = fakeHost({
      ...handlers({ sessions: [running], messages: [user(onceRun)] }),
    });
    expect(await loadScribe(starting.host, "main")).toMatchObject({ state: "starting" });
    const older = fakeHost(
      handlers({
        sessions: [running],
        messages: [user(onceRun), assistant("Scribe status: done — old"), user(onceRun)],
      }),
    );
    const view = await loadScribe(older.host, "main");
    expect(view.state).toBe("starting");
    expect(view.status).toBeUndefined();
  });
});

describe("startScribe", () => {
  const setup: Setup = { mode: "ongoing", since: "30d", timezone: "Europe/Lisbon" };

  const once: Setup = { ...setup, mode: "once" };

  it("Learn once creates the dock conversation, then sends the run prompt to it with a stable idempotency key", async () => {
    const { host, calls, creates } = fakeHost({ "chat.send": () => ({ ok: true }) });
    const key = await startScribe(host, "main", once, undefined, "attempt-1");
    expect(key).toBe("agent:main:scribe");
    expect(creates).toEqual([{ agentId: "main", displayName: "Scribe · Learn from GBrain", surface: "plugin-dock" }]);
    expect(calls).toEqual([
      {
        method: "chat.send",
        params: {
          sessionKey: "agent:main:scribe",
          agentId: "main",
          message: runPrompt(once),
          idempotencyKey: "knowledge:scribe:gbrain:agent:main:scribe:attempt-1",
        },
      },
    ]);
  });

  it("Keep learning declares the automation in the new conversation and runs it at once", async () => {
    const { host, calls } = fakeHost({
      "cron.list": () => ({ jobs: [] }),
      "cron.add": () => ({ created: true, job: { id: "job-7" } }),
      "cron.run": () => ({ enqueued: true }),
    });
    await startScribe(host, "main", setup, undefined, "1");
    expect(calls.map((call) => call.method)).toEqual(["cron.list", "cron.add", "cron.run"]);
    expect(calls[1]?.params).toMatchObject({
      sessionKey: "agent:main:scribe",
      sessionTarget: "current",
      declarationKey: "knowledge:scribe:gbrain",
      pacing: { max: "1h" },
      payload: { kind: "agentTurn", message: runPrompt(setup) },
    });
    expect(calls[2]?.params).toEqual({ id: "job-7", mode: "force" });
  });

  it("Keep learning fails when the add does not answer with a job", async () => {
    const { host } = fakeHost({ "cron.list": () => ({ jobs: [] }), "cron.add": () => ({ created: false }) });
    await expect(startScribe(host, "main", setup, undefined, "1")).rejects.toThrow(/could not be created/);
  });

  it("reuses the conversation it already has, and restores an archived one first", async () => {
    const reuse = fakeHost({ "chat.send": () => ({}) });
    await startScribe(reuse.host, "main", once, session, "2");
    expect(reuse.creates).toEqual([]);
    expect(reuse.calls.map((call) => call.method)).toEqual(["chat.send"]);

    const restore = fakeHost({ "sessions.patch": () => ({}), "chat.send": () => ({}) });
    await startScribe(restore.host, "main", once, { ...session, archived: true, sessionId: "sid" }, "3");
    expect(restore.calls[0]).toEqual({
      method: "sessions.patch",
      params: { key: "agent:main:scribe", agentId: "main", archived: false, expectedSessionId: "sid" },
    });
  });

  it("fails when the conversation cannot be created, and sends nothing", async () => {
    const { host, calls } = fakeHost({}, null);
    await expect(startScribe(host, "main", setup, undefined, "1")).rejects.toThrow(/could not be created/);
    expect(calls).toEqual([]);
  });
});

describe("startScribe over existing automations", () => {
  const setup: Setup = { mode: "ongoing", since: "30d", timezone: "Europe/Lisbon" };
  const row = (id: string, extra: Record<string, unknown> = {}) => ({
    ...job(),
    id,
    declarationKey: "knowledge:scribe:gbrain",
    ...extra,
  });

  it("updates the one it wrote for this conversation, removes the rest, and runs it", async () => {
    const { host, calls } = fakeHost({
      "cron.list": () => ({
        jobs: [
          row("other", { sessionKey: "agent:main:elsewhere", configRevision: "rev-3" }),
          row("mine"),
        ],
      }),
      "cron.remove": () => ({}),
      "cron.update": () => ({}),
      "cron.run": () => ({ ran: true }),
    });
    await startScribe(host, "main", setup, session, "1");
    expect(calls.map((call) => [call.method, call.params.id])).toEqual([
      ["cron.list", undefined],
      ["cron.remove", "other"],
      ["cron.update", "mine"],
      ["cron.run", "mine"],
    ]);
    expect(calls[1]?.params).toEqual({ id: "other", expectedConfigRevision: "rev-3" });
    expect(calls[2]?.params).toMatchObject({ expectedConfigRevision: "rev-9", patch: { enabled: true, pacing: { max: "1h" } } });
  });

  it("replaces an automation an agent turn created", async () => {
    const { host, calls } = fakeHost({
      "cron.list": () => ({ jobs: [row("agent-made", { scheduledToolPolicy: { mode: "account" } })] }),
      "cron.remove": () => ({}),
      "cron.add": () => ({ created: true, job: { id: "fresh" } }),
      "cron.run": () => ({ enqueued: true }),
    });
    await startScribe(host, "main", setup, session, "1");
    expect(calls.map((call) => call.method)).toEqual(["cron.list", "cron.remove", "cron.add", "cron.run"]);
  });

  it("accepts a run the scheduler already has going, and names why it refused otherwise", async () => {
    const going = fakeHost({
      "cron.list": () => ({ jobs: [row("mine")] }),
      "cron.update": () => ({}),
      "cron.run": () => ({ ok: true, reason: "already-running" }),
    });
    await startScribe(going.host, "main", setup, session, "1");
    const refused = fakeHost({
      "cron.list": () => ({ jobs: [row("mine")] }),
      "cron.update": () => ({}),
      "cron.run": () => ({ ok: true, reason: "disabled" }),
    });
    await expect(startScribe(refused.host, "main", setup, session, "1")).rejects.toThrow("the automation is disabled");
  });
});

describe("findKnowledge", () => {
  it("reads whether the Knowledge plugin is enabled, and says unknown when the inventory cannot tell", async () => {
    const answer = (plugins: unknown[]) => fakeHost({ "plugins.list": () => ({ plugins }) }).host;
    expect(await findKnowledge(answer([{ id: "knowledge", enabled: true }]))).toBe("on");
    expect(await findKnowledge(answer([{ id: "knowledge", enabled: false, state: "disabled" }]))).toBe("off");
    expect(await findKnowledge(answer([{ id: "other", enabled: false }]))).toBe("unknown");
    expect(await findKnowledge(fakeHost({}).host)).toBe("unknown");
  });
});

describe("runPrompt", () => {
  const ongoing: Setup = { mode: "ongoing", since: "30d", timezone: "Europe/Lisbon" };

  it("is the scheduled run for Keep learning: pages, idle check in 1h, a status line, no setup steps", () => {
    const prompt = runPrompt(ongoing);
    expect(prompt).toContain("Scheduled run of the Knowledge scribe");
    expect(prompt).toContain("changed in the last 30 days");
    expect(prompt).toContain("next check in 1h");
    expect(prompt).toContain("Scribe status: on");
    expect(prompt).not.toContain("Add the automation");
  });

  it("names the brains only when some were left out", () => {
    expect(runPrompt(ongoing)).not.toContain("GBrain brains:");
    expect(runPrompt({ ...ongoing, brains: ["gbrain-team", "gbrain-user"] })).toContain(
      "GBrain brains: gbrain-team and gbrain-user.",
    );
  });

  it("runs once without scheduling anything", () => {
    const prompt = runPrompt({ mode: "once", since: "all", timezone: "Europe/Lisbon" });
    expect(prompt).toContain("Runs once, now, in this turn. Nothing is scheduled.");
    expect(prompt).toContain("Scribe status: done");
    expect(prompt).not.toContain("automations tool");
  });
});

describe("automation controls", () => {
  it("pauses and resumes against the revision it read, and turns the automation off", async () => {
    const { host, calls } = fakeHost({ "cron.update": () => ({}), "cron.remove": () => ({}) });
    await setPaused(host, job(), true);
    await setPaused(host, job(), false);
    await turnOff(host, job());
    expect(calls).toEqual([
      { method: "cron.update", params: { id: "job-1", patch: { enabled: false }, expectedConfigRevision: "rev-9" } },
      { method: "cron.update", params: { id: "job-1", patch: { enabled: true }, expectedConfigRevision: "rev-9" } },
      { method: "cron.remove", params: { id: "job-1", expectedConfigRevision: "rev-9" } },
    ]);
  });

  it("runs now only when the scheduler queued or ran it", async () => {
    for (const answer of [{ enqueued: true }, { ran: true }, { ok: true, reason: "already-running" }]) {
      const { host, calls } = fakeHost({ "cron.run": () => answer });
      await runNow(host, job());
      expect(calls).toEqual([{ method: "cron.run", params: { id: "job-1", mode: "force" } }]);
    }
    const stopped = fakeHost({ "cron.run": () => ({ ok: true, reason: "stopped" }) });
    await expect(runNow(stopped.host, job())).rejects.toThrow("the scheduler is stopped");
    const unknown = fakeHost({ "cron.run": () => ({ ok: true }) });
    await expect(runNow(unknown.host, job())).rejects.toThrow("not accepted");
  });
});
