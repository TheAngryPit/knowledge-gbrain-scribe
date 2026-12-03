import { defineControlUiPlugin } from "openclaw/plugin-sdk/control-ui";
import { SCRIBE_TITLE, SINCE_WORDS, listWords, type Mode, type Since } from "./prompts.js";
import {
  findBrains,
  findKnowledge,
  loadScribe,
  runNow,
  setPaused,
  startScribe,
  turnOff,
  type Brains,
  type KnowledgePlugin,
  type ScribeHost,
  type ScribeState,
  type ScribeView,
} from "./scribe.js";
import "./control-ui.css";

const PAGE = "learn-from-gbrain";
const SINCE_OPTIONS: readonly (readonly [Since, string])[] = [
  ["30d", SINCE_WORDS["30d"]],
  ["today", SINCE_WORDS.today],
  ["all", SINCE_WORDS.all],
];

const STATE_LABEL: Record<ScribeState, string> = {
  "not-started": "Not started",
  starting: "Starting",
  on: "On",
  attention: "Needs attention",
  paused: "Paused",
  failing: "Failing",
  done: "Done",
};

function el(tag: string, props: Record<string, unknown> = {}, ...children: (Node | string)[]) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function input(type: "checkbox" | "radio", checked: boolean, name?: string) {
  const node = document.createElement("input");
  node.type = type;
  node.checked = checked;
  if (name) node.name = name;
  return node;
}

function select(label: string) {
  const node = document.createElement("select");
  node.setAttribute("aria-label", label);
  return node;
}

export type PageHost = ScribeHost & {
  redact: (text: string) => string;
  locale?: string;
  connection: { canWrite: boolean; canAdmin: boolean };
  agents: {
    selectedId?: string | null;
    defaultId?: string | null;
    rows: readonly { id: string; name?: string }[];
  };
  onEvent: (event: "cron.inventory.changed", listener: () => void) => () => void;
};

export function mountPage(container: HTMLElement, host: PageHost, signal: AbortSignal) {
  const choice: { mode: Mode; since: Since; unticked: Set<string> } = {
    mode: "ongoing",
    since: "30d",
    unticked: new Set(),
  };
  let agentId = host.agents.selectedId ?? host.agents.defaultId ?? "";
  let brains: Brains = { known: false };
  let knowledge: KnowledgePlugin = "unknown";
  let view: ScribeView = { state: "not-started" };
  let busy = false;
  let actionError = "";
  let loadError = "";
  let startedAfter: number | undefined;
  let loadId = 0;
  const offered = new Set<string>();
  const root = el("section", { className: "gbrain-scribe" });
  container.append(root);

  const errorText = (error: unknown) => host.redact(String(error instanceof Error ? error.message : error));

  async function load() {
    const id = ++loadId;
    if (!agentId) return render();
    try {
      const knowing = findKnowledge(host);
      const nextView = await loadScribe(host, agentId);
      const [nextBrains, nextKnowledge] = await Promise.all([
        findBrains(host, agentId, nextView.session?.key),
        knowing,
      ]);
      if (id !== loadId || signal.aborted) return;
      brains = nextBrains;
      if (brains.known && brains.unconfirmed) {
        for (const name of brains.names.filter((name) => !offered.has(name))) {
          offered.add(name);
          if (!/gbrain/i.test(name)) choice.unticked.add(name);
        }
      }
      view = nextView;
      knowledge = nextKnowledge;
      if (startedAfter !== undefined) {
        if ((view.sent ?? 0) > startedAfter) startedAfter = undefined;
        else view = { ...view, state: "starting" };
      }
      loadError = "";
    } catch (error) {
      if (id !== loadId || signal.aborted) return;
      loadError = errorText(error);
    }
    render();
  }

  async function act(work: () => Promise<unknown>) {
    busy = true;
    actionError = "";
    render();
    try {
      await work();
    } catch (error) {
      actionError = errorText(error);
    }
    busy = false;
    await load();
  }

  function selectedBrains() {
    if (!brains.known) return [];
    return brains.names.filter((name) => !choice.unticked.has(name));
  }

  function start() {
    const known = brains;
    if (!known.known) return;
    const chosen = selectedBrains();
    const before = view.sent ?? 0;
    void act(async () => {
      await startScribe(
        host,
        agentId,
        {
          mode: choice.mode,
          since: choice.since,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          brains: chosen,
        },
        view.session,
        String(Date.now()),
      );
      startedAfter = choice.mode === "once" ? before : undefined;
    });
  }

  function agentPicker() {
    const picker = select("Agent");
    for (const row of host.agents.rows) {
      picker.append(el("option", { value: row.id, selected: row.id === agentId }, row.name ?? row.id));
    }
    picker.onchange = () => {
      agentId = picker.value;
      choice.unticked.clear();
      offered.clear();
      view = { state: "not-started" };
      startedAfter = undefined;
      actionError = "";
      void load();
    };
    return picker;
  }

  function brainSection() {
    const box = el("div", { className: "gbrain-brains" }, el("h2", {}, "GBrain brains"));
    if (!brains.known) {
      const waiting = brains.pending;
      box.append(
        el(
          "p",
          {},
          waiting
            ? `Not connected yet: ${waiting.length ? listWords(waiting) : "the agent's MCP servers"} connect${waiting.length === 1 ? "s" : ""} on the agent's next turn. Send the agent a message, then reload.`
            : "Not connected yet: this agent has not run with a GBrain server. Connect one, send the agent a message, then reload.",
        ),
      );
      return box;
    }
    if (!brains.names.length) {
      box.append(
        el(
          "p",
          {},
          "This agent reaches no GBrain brain. GBrain must list list_pages and get_page to OpenClaw. Serve it over HTTP (gbrain serve --http ... --advertise full) or, over stdio, with --advertise full and only one client of a PGLite brain.",
        ),
      );
      return box;
    }
    if (brains.unconfirmed) {
      box.append(
        el(
          "p",
          {},
          `Not connected yet: ${listWords(brains.names)} connect${brains.names.length === 1 ? "s" : ""} on the agent's next turn. The first run checks which ones are GBrain brains; tick those.`,
        ),
      );
    }
    for (const name of brains.names) {
      const tick = input("checkbox", !choice.unticked.has(name));
      tick.onchange = () => {
        if (tick.checked) choice.unticked.delete(name);
        else choice.unticked.add(name);
        render();
      };
      box.append(el("label", {}, tick, ` ${name}`));
    }
    return box;
  }

  function choices() {
    const once = input("radio", choice.mode === "once", "mode");
    const ongoing = input("radio", choice.mode === "ongoing", "mode");
    once.onchange = () => {
      choice.mode = "once";
      render();
    };
    ongoing.onchange = () => {
      choice.mode = "ongoing";
      render();
    };
    const since = select("Pages");
    for (const [key, words] of SINCE_OPTIONS) {
      since.append(el("option", { value: key, selected: key === choice.since }, words));
    }
    since.onchange = () => {
      const picked = SINCE_OPTIONS.find(([key]) => key === since.value);
      if (picked) choice.since = picked[0];
    };
    return el(
      "div",
      { className: "gbrain-choices" },
      el("label", {}, once, " Learn once"),
      el("label", {}, ongoing, " Keep learning"),
      el("label", {}, "Pages ", since),
    );
  }

  function button(label: string, onClick: () => void, disabled = false) {
    const node = el("button", { type: "button", textContent: label, disabled: disabled || busy });
    node.addEventListener("click", onClick);
    return node;
  }

  function stateSection() {
    const { job, status } = view;
    const box = el(
      "div",
      { className: "gbrain-state" },
      el("h2", {}, "Status"),
      el("p", { className: `gbrain-badge gbrain-${view.state}` }, STATE_LABEL[view.state]),
    );
    if (status?.summary) box.append(el("p", {}, host.redact(status.summary)));
    if (job?.state.lastError) box.append(el("p", {}, host.redact(job.state.lastError)));
    if (job?.state.nextRunAtMs) {
      box.append(el("p", {}, `Next run ${new Date(job.state.nextRunAtMs).toLocaleString(host.locale)}`));
    }
    const canWrite = host.connection.canWrite;
    const canAdmin = host.connection.canAdmin;
    const actions = el("div", { className: "gbrain-actions" });
    if (job) {
      actions.append(
        button(job.enabled ? "Pause" : "Resume", () => void act(() => setPaused(host, job, job.enabled)), !canAdmin),
        button("Run now", () => void act(() => runNow(host, job)), !canAdmin || !job.enabled),
        button("Turn off", () => void act(() => turnOff(host, job)), !canAdmin),
      );
    }
    const allowed = canWrite && (choice.mode === "once" || canAdmin);
    const canStart = allowed && knowledge !== "off" && brains.known && selectedBrains().length > 0;
    actions.append(
      button(view.state === "not-started" || view.state === "done" ? "Start" : "Start again", start, !canStart),
    );
    box.append(actions);
    if (!canAdmin) {
      box.append(
        el("p", {}, "Keep learning, Pause, Run now and Turn off need the operator.admin scope. Learn once does not."),
      );
    }
    return box;
  }

  function render() {
    if (signal.aborted) return;
    const children: Node[] = [el("h1", {}, SCRIBE_TITLE), agentPicker()];
    if (knowledge === "off") {
      children.push(
        el(
          "p",
          { className: "gbrain-note" },
          "Knowledge is off, so Learn from GBrain cannot start. Run `openclaw plugins enable knowledge`, then restart the Gateway.",
        ),
      );
    }
    children.push(brainSection(), choices(), stateSection());
    const message = actionError || loadError;
    if (message) {
      const alert = el("p", { className: "gbrain-error" }, message);
      alert.setAttribute("role", "alert");
      children.push(alert);
    }
    root.replaceChildren(...children);
  }

  const stopEvents = host.onEvent("cron.inventory.changed", () => void load());
  const poll = setInterval(() => {
    if (view.state === "starting" && !busy) void load();
  }, 5000);
  const cleanup = () => {
    stopEvents();
    clearInterval(poll);
  };
  signal.addEventListener("abort", cleanup);
  render();
  void load();
  return {
    dispose: () => {
      signal.removeEventListener("abort", cleanup);
      cleanup();
      root.remove();
    },
  };
}

export default defineControlUiPlugin({
  id: "gbrain-scribe",
  activate(host) {
    host.ui.registerNavigation({ id: PAGE, label: SCRIBE_TITLE, page: { id: PAGE }, icon: "fileText" });
    host.ui.registerPage({
      id: PAGE,
      label: SCRIBE_TITLE,
      mount: (container, context) => mountPage(container, context.host, context.signal),
    });
  },
});
