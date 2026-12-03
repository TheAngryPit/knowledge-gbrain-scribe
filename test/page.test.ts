import { afterEach, describe, expect, it, vi } from "vitest";
import { mountPage } from "../src/control-ui.js";
import { SCRIBE_LABEL } from "../src/prompts.js";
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
  extra?: Handlers;
};

function handlers({ jobs = [liveJob], messages = () => [], runs = [], extra = {} }: Setup): Handlers {
  return {
    "sessions.list": () => ({ sessions: [{ key: "agent:main:latest" }] }),
    "tools.effective": () => ({ groups: [{ tools: brainTools }] }),
    "cron.list": () => ({ jobs }),
    "sessions.describe": () => ({ session }),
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
  const button = (label: string) => {
    const found = [...container.querySelectorAll("button")].find((node) => node.textContent === label);
    if (!found) throw new Error(`no ${label} button`);
    return found;
  };
  const click = async (label: string) => {
    button(label).click();
    await flush();
  };
  return { ...made, page, abort, badge, alert, button, click };
}

const methods = (calls: { method: string }[]) => calls.map((call) => call.method);

afterEach(() => vi.useRealTimers());

describe("Learn from GBrain page", () => {
  it("Start sends the setup into the conversation and never adds an automation itself", async () => {
    const page = await mount({ jobs: [], extra: { "chat.send": () => ({}) } });
    await page.click("Start");
    expect(methods(page.calls)).toContain("chat.send");
    expect(methods(page.calls)).not.toContain("cron.add");
    expect(page.badge()).toBe("Starting");
  });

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

  it("leaves Run now, Turn off and Pause off for an operator without admin scope", async () => {
    const page = await mount(
      { messages: () => [user("setup"), assistant("Scribe status: on — ok")] },
      { canWrite: true, canAdmin: false },
    );
    for (const label of ["Pause", "Run now", "Turn off"]) {
      expect(page.button(label).disabled, label).toBe(true);
    }
    expect(page.button("Start again").disabled).toBe(false);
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

  it("shows Starting after Start again over a live job, then Failing when the new status line says failed", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout"] });
    let messages: unknown[] = [user("setup"), assistant("Scribe status: on — automation added")];
    const page = await mount({
      messages: () => messages,
      extra: {
        "chat.send": () => {
          messages = [...messages, user("setup again")];
          return {};
        },
      },
    });
    expect(page.badge()).toBe("On");
    await page.click("Start again");
    expect(page.badge()).toBe("Starting");
    messages = [...messages, assistant("Scribe status: failed — knowledge_status said writes are disabled")];
    await vi.advanceTimersByTimeAsync(5000);
    await flush();
    expect(page.badge()).toBe("Failing");
  });

  it("stays Starting while the sent setup is not yet in the history", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout"] });
    const messages = [user("setup"), assistant("Scribe status: on — automation added")];
    const page = await mount({ messages: () => messages, extra: { "chat.send": () => ({}) } });
    await page.click("Start again");
    expect(page.badge()).toBe("Starting");
    await vi.advanceTimersByTimeAsync(5000);
    expect(page.badge()).toBe("Starting");
  });

  it("dispose unsubscribes events and stops polling even when the signal never aborts", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout"] });
    let messages: unknown[] = [user("setup"), assistant("Scribe status: on — ok")];
    const page = await mount({
      messages: () => messages,
      extra: {
        "chat.send": () => {
          messages = [...messages, user("again")];
          return {};
        },
      },
    });
    await page.click("Start again");
    expect(page.listeners.has("cron.inventory.changed")).toBe(true);
    page.page.dispose();
    expect(page.listeners.size).toBe(0);
    const before = page.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(page.calls.length).toBe(before);
  });
});
