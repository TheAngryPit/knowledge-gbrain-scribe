import { afterEach, describe, expect, it, vi } from "vitest";
import { mountPage } from "../src/control-ui.js";
import { ONCE_LEAD, SCRIBE_LABEL } from "../src/prompts.js";
import { flush, makeHost, newContainer, type Handlers } from "./support/page-host.js";

const KEY = "agent:main:scribe";
const session = { key: KEY, displayName: SCRIBE_LABEL, status: "done" };
const liveJob = {
  id: "job-1",
  declarationKey: "knowledge:scribe:gbrain",
  enabled: true,
  configRevision: "rev-1",
  sessionTarget: "current",
  sessionKey: KEY,
  state: { lastRunAtMs: 1, lastRunStatus: "ok", consecutiveErrors: 0, nextRunAtMs: 4_102_444_800_000 },
};
const brainTools = ["list_pages", "get_page"].map((mcpToolName) => ({
  source: "mcp",
  mcpServer: "brain-a",
  mcpToolName,
}));
const user = (content: string) => ({ role: "user", content });
const assistant = (content: string) => ({ role: "assistant", content });

type Setup = {
  jobs?: unknown[];
  messages?: () => unknown[];
  runs?: unknown[];
  tools?: unknown[];
  knowledgeEnabled?: boolean;
  sessionRow?: () => unknown;
  extra?: Handlers;
};

function handlers({
  jobs = [liveJob],
  messages = () => [],
  runs = [],
  tools = brainTools,
  knowledgeEnabled = true,
  sessionRow = () => session,
  extra = {},
}: Setup): Handlers {
  return {
    "sessions.list": () => ({ sessions: [{ key: "agent:main:latest" }] }),
    "tools.effective": () => ({ groups: [{ tools }] }),
    "plugins.list": () => ({ plugins: [{ id: "knowledge", installed: true, enabled: knowledgeEnabled }] }),
    "cron.list": () => ({ jobs }),
    "sessions.describe": (params) => ({ session: params.key === KEY ? sessionRow() : undefined }),
    "chat.history": () => ({ messages: messages() }),
    "cron.runs": () => ({ entries: runs }),
    ...extra,
  };
}

async function mount(setup: Setup, connection = { canWrite: true, canAdmin: true }) {
  const made = makeHost(handlers(setup), connection);
  const container = newContainer();
  const abort = new AbortController();
  const page = mountPage(container, made.host, abort.signal);
  await flush();
  const badge = () => container.querySelector(".gbrain-badge")?.textContent;
  const alert = () => container.querySelector(".gbrain-error")?.textContent;
  const text = () => container.textContent ?? "";
  const button = (label: string) => {
    const found = [...container.querySelectorAll("button")].find((node) => node.textContent === label);
    if (!found) throw new Error(`no ${label} button`);
    return found;
  };
  const click = async (label: string) => {
    button(label).click();
    await flush();
  };
  const choose = (label: string) => {
    const radio = [...container.querySelectorAll("label")]
      .find((node) => node.textContent?.includes(label))
      ?.querySelector("input");
    if (!radio) throw new Error(`no ${label} choice`);
    radio.onchange?.call(radio, new Event("change"));
  };
  return { ...made, page, abort, badge, alert, text, button, click, choose };
}

const methods = (calls: { method: string }[]) => calls.map((call) => call.method);
const callsOf = (calls: { method: string; params: Record<string, unknown> }[], method: string) =>
  calls.filter((call) => call.method === method).map((call) => call.params);

afterEach(() => vi.useRealTimers());

describe("Learn from GBrain page: Start", () => {
  it("Keep learning declares one automation the way vanilla Knowledge does, then runs it now", async () => {
    const jobs: unknown[] = [];
    const page = await mount({
      jobs,
      extra: {
        "cron.add": () => {
          jobs.push({ ...liveJob, id: "job-new", state: {} });
          return { created: true, job: { id: "job-new" } };
        },
        "cron.run": () => ({ ok: true, enqueued: true }),
      },
    });
    await page.click("Start");
    expect(callsOf(page.calls, "cron.add")).toEqual([
      {
        delivery: { mode: "none" },
        failureAlert: { after: 2 },
        name: "Knowledge scribe · Learn from GBrain",
        sessionKey: KEY,
        sessionTarget: "current",
        enabled: true,
        schedule: { kind: "cron", expr: "* * * * *", tz: expect.any(String) },
        pacing: { max: "1h" },
        agentId: "main",
        declarationKey: "knowledge:scribe:gbrain",
        payload: {
          toolsAllow: ["*"],
          kind: "agentTurn",
          message: expect.stringContaining("Scheduled run of the Knowledge scribe"),
        },
      },
    ]);
    const added = callsOf(page.calls, "cron.add")[0];
    expect(JSON.stringify(added)).toContain("next check in 1h");
    expect(callsOf(page.calls, "cron.run")).toEqual([{ id: "job-new", mode: "force" }]);
    expect(methods(page.calls)).not.toContain("chat.send");
    expect(page.badge()).toBe("Starting");
  });

  it("Start again keeps this conversation's automation, updates it in place and removes the others", async () => {
    const other = { ...liveJob, id: "dup", configRevision: "rev-2", sessionKey: "agent:main:other" };
    const page = await mount({
      jobs: [liveJob, other],
      messages: () => [assistant("Scribe status: on — ok")],
      extra: { "cron.update": () => ({}), "cron.remove": () => ({}), "cron.run": () => ({ ran: true }) },
    });
    await page.click("Start again");
    expect(callsOf(page.calls, "cron.remove")).toEqual([{ id: "dup", expectedConfigRevision: "rev-2" }]);
    expect(callsOf(page.calls, "cron.update")).toEqual([
      {
        id: "job-1",
        patch: {
          name: "Knowledge scribe · Learn from GBrain",
          sessionKey: KEY,
          sessionTarget: "current",
          enabled: true,
          schedule: { kind: "cron", expr: "* * * * *", tz: expect.any(String) },
          pacing: { max: "1h" },
          payload: { kind: "agentTurn", message: expect.stringContaining("Scheduled run of the Knowledge scribe") },
        },
        expectedConfigRevision: "rev-1",
      },
    ]);
    expect(callsOf(page.calls, "cron.run")).toEqual([{ id: "job-1", mode: "force" }]);
    expect(methods(page.calls)).not.toContain("cron.add");
  });

  it("replaces an automation an agent turn created instead of updating it", async () => {
    const jobs: unknown[] = [{ ...liveJob, scheduledToolPolicy: { mode: "account" } }];
    const page = await mount({
      jobs,
      messages: () => [assistant("Scribe status: on — ok")],
      extra: {
        "cron.remove": () => jobs.splice(0),
        "cron.add": () => ({ created: true, job: { id: "job-new" } }),
        "cron.run": () => ({ enqueued: true }),
      },
    });
    await page.click("Start again");
    expect(callsOf(page.calls, "cron.remove")).toEqual([{ id: "job-1", expectedConfigRevision: "rev-1" }]);
    expect(callsOf(page.calls, "cron.add")).toHaveLength(1);
    expect(methods(page.calls)).not.toContain("cron.update");
  });

  it("Learn once sends the run prompt into the conversation and adds no automation", async () => {
    const page = await mount({ jobs: [], extra: { "chat.send": () => ({}) } });
    page.choose("Learn once");
    await page.click("Start");
    expect(callsOf(page.calls, "chat.send")).toEqual([
      {
        sessionKey: KEY,
        agentId: "main",
        message: expect.stringContaining("Run the Knowledge scribe"),
        idempotencyKey: expect.stringMatching(/^knowledge:scribe:gbrain:agent:main:scribe:\d+$/),
      },
    ]);
    expect(methods(page.calls)).not.toContain("cron.add");
    expect(methods(page.calls)).not.toContain("cron.run");
    expect(page.badge()).toBe("Starting");
  });

  it("keeps the error of a refused add visible, and of a run the scheduler refuses", async () => {
    const refused = await mount({
      jobs: [],
      extra: {
        "cron.add": () => {
          throw new Error("missing scope: operator.admin");
        },
      },
    });
    await refused.click("Start");
    expect(refused.alert()).toContain("missing scope: operator.admin");

    const stopped = await mount({
      jobs: [],
      extra: {
        "cron.add": () => ({ created: true, job: { id: "job-new" } }),
        "cron.run": () => ({ ok: true, ran: false, reason: "stopped" }),
      },
    });
    await stopped.click("Start");
    expect(stopped.alert()).toContain("the scheduler is stopped");
  });

  it("leaves Keep learning off for an operator without admin scope, says why, and still allows Learn once", async () => {
    const page = await mount({ jobs: [], extra: { "chat.send": () => ({}) } }, { canWrite: true, canAdmin: false });
    expect(page.button("Start").disabled).toBe(true);
    expect(page.text()).toContain("operator.admin");
    page.choose("Learn once");
    expect(page.button("Start").disabled).toBe(false);
    await page.click("Start");
    expect(methods(page.calls)).toContain("chat.send");
  });

  it("says Knowledge is off and keeps Start off while the plugin is disabled", async () => {
    const page = await mount({ jobs: [], knowledgeEnabled: false });
    expect(page.text()).toContain("openclaw plugins enable knowledge");
    expect(page.text()).toContain("restart the Gateway");
    expect(page.button("Start").disabled).toBe(true);
    page.choose("Learn once");
    expect(page.button("Start").disabled).toBe(true);
  });

  it("names the likely fix when no GBrain brain is found", async () => {
    const page = await mount({ jobs: [], tools: [] });
    expect(page.text()).toContain("list_pages and get_page");
    expect(page.text()).toContain("--advertise full");
    expect(page.text()).toContain("PGLite");
    expect(page.button("Start").disabled).toBe(true);
  });
});

describe("Learn from GBrain page: brains", () => {
  const bySession = (sessions: Record<string, unknown>) => ({
    "tools.effective": (params: Record<string, unknown>) => sessions[String(params.sessionKey)] ?? { groups: [] },
  });

  it("finds the brain after a scheduled run, when the newest session is the run's own child session", async () => {
    const page = await mount({
      jobs: [],
      extra: {
        "sessions.list": () => ({ sessions: [{ key: "agent:main:cron:job-1:run:r1" }] }),
        ...bySession({ "agent:main:main": { groups: [{ tools: brainTools }] } }),
      },
    });
    expect(page.text()).toContain("brain-a");
    expect(page.text()).not.toContain("Not connected yet");
    expect(page.button("Start").disabled).toBe(false);
  });

  it("finds the brain in the scribe conversation when no other session holds it", async () => {
    const page = await mount({
      jobs: [liveJob],
      extra: {
        "sessions.list": () => ({ sessions: [{ key: "agent:main:cron:job-1:run:r1" }] }),
        ...bySession({ [KEY]: { groups: [{ tools: brainTools }] } }),
      },
    });
    expect(page.text()).toContain("brain-a");
  });

  it.each(["mcp-not-yet-connected", "mcp-not-yet-listed", "mcp-stale-catalog"])(
    "offers %s servers as brains the first run checks, ticks the GBrain ones, and starts with their real names",
    async (id) => {
      const jobs: unknown[] = [];
      const page = await mount({
        jobs,
        extra: {
          "tools.effective": () => ({
            groups: [],
            notices: [{ id, severity: "info", message: "MCP servers are not connected.", servers: ["gbrain-pit", "memory", "gbrain-hive"] }],
          }),
          "cron.add": () => {
            jobs.push({ ...liveJob, id: "job-new", state: {} });
            return { created: true, job: { id: "job-new" } };
          },
          "cron.run": () => ({ enqueued: true }),
        },
      });
      expect(page.text()).toContain("gbrain-hive, gbrain-pit and memory connect on the agent's next turn");
      expect(page.text()).toContain("The first run checks");
      expect(page.text()).not.toContain("has not run with a GBrain server");
      expect(page.button("Start").disabled).toBe(false);
      await page.click("Start");
      expect(JSON.stringify(callsOf(page.calls, "cron.add"))).toContain("GBrain brains: gbrain-hive and gbrain-pit.");
    },
  );

  it("keeps a brain it showed as confirmed ticked when a later load lists it as not connected yet", async () => {
    let connected = true;
    const page = await mount({
      jobs: [],
      extra: {
        "tools.effective": () =>
          connected
            ? { groups: [{ tools: brainTools.map((tool) => ({ ...tool, mcpServer: "notes" })) }] }
            : { groups: [], notices: [{ id: "mcp-not-yet-connected", servers: ["notes"] }] },
        "chat.send": () => ({ ok: true }),
      },
    });
    page.choose("Learn once");
    connected = false;
    await page.click("Start");
    expect(page.text()).toContain("The first run checks");
    expect(page.button("Start again").disabled).toBe(false);
    await page.click("Start again");
    const sent = callsOf(page.calls, "chat.send");
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent[1])).toContain("GBrain brains: notes.");
  });

  it("names every ticked brain in the run, so a guest that sees only sanitized server names keeps the real ones", async () => {
    const jobs: unknown[] = [];
    const page = await mount({
      jobs,
      extra: {
        "cron.add": () => {
          jobs.push({ ...liveJob, id: "job-new", state: {} });
          return { created: true, job: { id: "job-new" } };
        },
        "cron.run": () => ({ enqueued: true }),
      },
    });
    await page.click("Start");
    expect(JSON.stringify(callsOf(page.calls, "cron.add"))).toContain("GBrain brains: brain-a.");
  });
});

describe("Learn from GBrain page: state", () => {
  it("shows Failing when the latest run of a current-target job reports a failed status", async () => {
    const page = await mount({
      messages: () => [user("setup"), assistant("Scribe status: on — automation added")],
      runs: [
        {
          ts: 2,
          runId: "r1",
          sessionKey: "agent:main:cron:r1",
          status: "ok",
          summary: "Scribe status: failed — this conversation lacks the owner's private Knowledge access.",
        },
      ],
    });
    expect(page.badge()).toBe("Failing");
    expect(methods(page.calls)).toContain("cron.runs");
  });

  it("reads the run's transcript when its summary carries no status line", async () => {
    const page = await mount({
      messages: () => [user("setup"), assistant("Scribe status: on — ok")],
      runs: [{ ts: 2, runId: "r1", sessionKey: "agent:main:cron:r1", status: "ok", summary: "done" }],
      extra: {
        "cron.history": () => ({ messages: [assistant("Scribe status: needs attention — no access")] }),
      },
    });
    expect(page.badge()).toBe("Needs attention");
  });

  describe("the newest outcome wins", () => {
    const boundJob = { ...liveJob, sessionTarget: `session:${KEY}` };
    const oldReply = "Scribe status: failed — Automation creation was rejected.";
    const newSummary = "Scribe status: failed — Importer failed twice because its session-store interface is incompatible.";
    const run = { runAtMs: 3000, ts: 3500, runId: "r1", sessionKey: "agent:main:cron:r1", status: "ok", summary: newSummary };

    it("shows a scheduled run's own status over an older chat reply, for a job bound to its conversation", async () => {
      const page = await mount({
        jobs: [boundJob],
        messages: () => [
          { ...user("setup"), timestamp: 1000 },
          { ...assistant(oldReply), timestamp: 2000 },
        ],
        runs: [run],
      });
      expect(page.badge()).toBe("Failing");
      expect(page.text()).toContain("Importer failed twice");
      expect(page.text()).not.toContain("Automation creation was rejected");
    });

    it("compares a run by when it finished, not when it started", async () => {
      const page = await mount({
        jobs: [boundJob],
        messages: () => [
          { ...user("setup"), timestamp: 1000 },
          { ...assistant(oldReply), timestamp: 3200 },
        ],
        runs: [run],
      });
      expect(page.text()).toContain("Importer failed twice");
    });

    it("shows a chat reply that is newer than the last run", async () => {
      const page = await mount({
        messages: () => [
          { ...user("setup"), timestamp: 1000 },
          { ...assistant("Scribe status: on — 3 pages read"), timestamp: 5000 },
        ],
        runs: [run],
      });
      expect(page.badge()).toBe("On");
      expect(page.text()).toContain("3 pages read");
    });

    it("lets the run win when the chat messages carry no time, and shows it while paused", async () => {
      const page = await mount({
        jobs: [{ ...boundJob, enabled: false }],
        messages: () => [user("setup"), assistant(oldReply)],
        runs: [run],
      });
      expect(page.badge()).toBe("Paused");
      expect(page.text()).toContain("Importer failed twice");
      expect(page.text()).not.toContain("Automation creation was rejected");
    });
  });

  it("leaves Run now, Turn off and Pause off for an operator without admin scope", async () => {
    const page = await mount(
      { messages: () => [user("setup"), assistant("Scribe status: on — ok")] },
      { canWrite: true, canAdmin: false },
    );
    for (const label of ["Pause", "Run now", "Turn off", "Start again"]) {
      expect(page.button(label).disabled, label).toBe(true);
    }
  });

  it("keeps the error of a refused action visible after the reload that follows it", async () => {
    const page = await mount({
      messages: () => [user("setup"), assistant("Scribe status: on — ok")],
      extra: { "cron.run": () => ({ ok: true, ran: false, reason: "stopped" }) },
    });
    await page.click("Run now");
    expect(page.alert()).toContain("the scheduler is stopped");
    expect(methods(page.calls).filter((method) => method === "cron.list")).toHaveLength(2);
  });

  it("shows Starting for an automation that has not run yet, and On once it has", async () => {
    const waiting = await mount({ jobs: [{ ...liveJob, state: {} }] });
    expect(waiting.badge()).toBe("Starting");
    const ran = await mount({ jobs: [liveJob] });
    expect(ran.badge()).toBe("On");
  });

  it("Learn once shows Starting until the sent turn lands in the history, then Done", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout"] });
    const row = { ...session, status: "running" };
    const onceRun = user(`${ONCE_LEAD}, in this conversation.`);
    let messages: unknown[] = [onceRun, assistant("Scribe status: done — old")];
    const page = await mount({
      jobs: [],
      messages: () => messages,
      sessionRow: () => row,
      extra: {
        "sessions.list": () => ({ sessions: [row] }),
        "chat.send": () => ({}),
      },
    });
    page.choose("Learn once");
    await page.click("Start");
    expect(page.badge()).toBe("Starting");
    await vi.advanceTimersByTimeAsync(5000);
    expect(page.badge()).toBe("Starting");
    messages = [...messages, onceRun, assistant("Scribe status: done — 3 pages")];
    await vi.advanceTimersByTimeAsync(5000);
    await flush();
    expect(page.badge()).toBe("Done");
  });

  it("dispose unsubscribes events and stops polling even when the signal never aborts", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout"] });
    const row = { ...session, status: "running" };
    const page = await mount({
      jobs: [],
      messages: () => [user("old"), assistant("Scribe status: done — old")],
      sessionRow: () => row,
      extra: { "sessions.list": () => ({ sessions: [row] }), "chat.send": () => ({}) },
    });
    page.choose("Learn once");
    await page.click("Start");
    expect(page.listeners.has("cron.inventory.changed")).toBe(true);
    page.page.dispose();
    expect(page.listeners.size).toBe(0);
    const before = page.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(page.calls.length).toBe(before);
  });
});
