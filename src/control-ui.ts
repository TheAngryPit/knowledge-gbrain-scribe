import { defineControlUiPlugin, type ControlUiHost } from "openclaw/plugin-sdk/control-ui";
import { SCRIBE_TITLE, SINCE_WORDS, type Mode, type Since } from "./prompts.js";
import {
  findBrains,
  loadScribe,
  runNow,
  setPaused,
  startScribe,
  turnOff,
  type Brains,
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

function mountPage(container: HTMLElement, host: ControlUiHost, signal: AbortSignal) {
  const choice = { mode: "ongoing" as Mode, since: "30d" as Since, unticked: new Set<string>() };
  let agentId = host.agents.selectedId ?? host.agents.defaultId ?? "";
  let brains: Brains = { known: false };
  let view: ScribeView = { state: "not-started" };
  let busy = false;
  let message = "";
  let loadId = 0;
  const root = el("section", { className: "gbrain-scribe" });
  container.append(root);

  async function load() {
    const id = ++loadId;
    if (!agentId) return render();
    try {
      const [nextBrains, nextView] = await Promise.all([
        findBrains(host, agentId),
        loadScribe(host, agentId),
      ]);
      if (id !== loadId || signal.aborted) return;
      brains = nextBrains;
      view = nextView;
      message = "";
    } catch (error) {
      if (id !== loadId || signal.aborted) return;
      message = host.redact(String(error instanceof Error ? error.message : error));
    }
    render();
  }

  async function act(work: () => Promise<unknown>) {
    busy = true;
    message = "";
    render();
    try {
      await work();
    } catch (error) {
      message = host.redact(String(error instanceof Error ? error.message : error));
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
    void act(() =>
      startScribe(
        host,
        agentId,
        {
          mode: choice.mode,
          since: choice.since,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          ...(chosen.length < known.names.length ? { brains: chosen } : {}),
        },
        view.session,
        String(Date.now()),
      ),
    );
  }

  function agentPicker() {
    const picker = select("Agent");
    for (const row of host.agents.rows) {
      picker.append(el("option", { value: row.id, selected: row.id === agentId }, row.name ?? row.id));
    }
    picker.onchange = () => {
      agentId = picker.value;
      host.agents.select(agentId);
      choice.unticked.clear();
      view = { state: "not-started" };
      void load();
    };
    return picker;
  }

  function brainSection() {
    const box = el("div", { className: "gbrain-brains" }, el("h2", {}, "GBrain brains"));
    if (!brains.known) {
      box.append(
        el(
          "p",
          {},
          "Not connected yet: this agent has not run with a GBrain server. Connect one, send the agent a message, then reload.",
        ),
      );
      return box;
    }
    if (!brains.names.length) {
      box.append(el("p", {}, "This agent reaches no GBrain brain. A server must list both list_pages and get_page."));
      return box;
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
    once.onchange = () => (choice.mode = "once");
    ongoing.onchange = () => (choice.mode = "ongoing");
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
    return el("button", { type: "button", textContent: label, disabled: disabled || busy, onclick: onClick });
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
    const actions = el("div", { className: "gbrain-actions" });
    if (job) {
      actions.append(
        button(job.enabled ? "Pause" : "Resume", () => void act(() => setPaused(host, job, job.enabled)), !host.connection.canAdmin),
        button("Run now", () => void act(() => runNow(host, job)), !canWrite || !job.enabled),
        button("Turn off", () => void act(() => turnOff(host, job)), !canWrite),
      );
    }
    const canStart = canWrite && brains.known && selectedBrains().length > 0;
    actions.append(
      button(view.state === "not-started" || view.state === "done" ? "Start" : "Start again", start, !canStart),
    );
    box.append(actions);
    return box;
  }

  function render() {
    if (signal.aborted) return;
    const children: Node[] = [el("h1", {}, SCRIBE_TITLE), agentPicker(), brainSection(), choices(), stateSection()];
    if (message) children.push(el("p", { className: "gbrain-error", role: "alert" }, message));
    root.replaceChildren(...children);
  }

  const stopEvents = host.onEvent("cron.inventory.changed", () => void load());
  const poll = setInterval(() => {
    if (view.state === "starting" && !busy) void load();
  }, 5000);
  signal.addEventListener("abort", () => {
    stopEvents();
    clearInterval(poll);
  });
  render();
  void load();
  return { dispose: () => root.remove() };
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
