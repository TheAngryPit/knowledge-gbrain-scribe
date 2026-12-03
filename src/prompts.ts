export const SCRIBE_TITLE = "Learn from GBrain";
export const SCRIBE_LABEL = `Scribe · ${SCRIBE_TITLE}`;
export const AUTOMATION_NAME = `Knowledge scribe · ${SCRIBE_TITLE}`;
export const DECLARATION_KEY = "knowledge:scribe:gbrain";
export const SESSION_TARGET = "current";
export const SCHEDULE = "* * * * *";
export const IDLE_CHECK = "1h";
export const PAGES_PER_RUN = 15;
export const GBRAIN_TOOLS = ["list_pages", "get_page"] as const;

export type Since = "30d" | "all" | "today";
export type Mode = "once" | "ongoing";

export type Setup = {
  mode: Mode;
  since: Since;
  brains?: readonly string[];
  timezone: string;
};

export const SINCE_WORDS: Record<Since, string> = {
  "30d": "changed in the last 30 days",
  all: "every page, whenever it last changed",
  today: "changed from today on (new and changed pages only)",
};

const PURPOSE =
  "This scribe reads the pages of the owner's GBrain brain through GBrain's MCP server (the GBrain plugin's, or one the owner connected over stdio or HTTP) and brings the people, companies, projects, decisions and commitments in them into Knowledge. GBrain itself is left as it is.";
const SKILL = "knowledge-gbrain-ingest";
const WORK =
  'Follow "Learn from GBrain" in the "Scribe runs" section of the knowledge-gbrain-ingest skill, for the GBrain pages in the settings. Never write, edit, capture, remember or forget anything in GBrain.';
const COUNTS =
  "GBrain pages read, imported, unchanged, duplicates, skipped and left pending, claims written, pages enriched and pages remaining";
const UNATTENDED = "Don't ask questions: nobody is watching this turn.";
const ACCESS =
  'Call knowledge_status. Go on when the scope is private and writes are enabled; a never-written store reports "unprovisioned" and is created by your first Knowledge call. Otherwise stop: this conversation lacks the owner\'s private Knowledge access.';
const FIX = "Starting it again from the Learn from GBrain page fixes it.";
const FAILED =
  "If a step fails, stop and end with `Scribe status: failed — <why>` instead. The status line is shown outside the vault: give counts, never vault content.";

const numbered = (steps: string[]) =>
  steps.map((step, i) => `${i + 1}. ${step.replaceAll("\n", "\n   ")}`);
const endStep = (state: "on" | "done", what: string) =>
  `End your reply with one line: \`Scribe status: ${state} — <${what}>\`.`;
export const ONCE_LEAD = `Run the Knowledge scribe "${SCRIBE_TITLE}" once`;

export const listWords = (items: readonly string[]) =>
  items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : (items[0] ?? "none");

function settings(setup: Setup) {
  const once = setup.mode === "once";
  return [
    ...(once ? ["Runs once, now, in this turn. Nothing is scheduled."] : []),
    `GBrain pages: ${SINCE_WORDS[setup.since]}.`,
    ...(setup.brains ? [`GBrain brains: ${listWords(setup.brains)}.`] : []),
    ...(once
      ? []
      : [
          `Each run: read ${PAGES_PER_RUN} pages with the model; the rest is imported in code.`,
          `When no page is left: ask for this automation's next check in ${IDLE_CHECK} (automations tool, action \`next_check\`, in \`${IDLE_CHECK}\`).`,
        ]),
  ];
}

/** The run message: sent once into the conversation, or stored as the automation's agent turn. Never includes vault content. */
export function runPrompt(setup: Setup) {
  const once = setup.mode === "once";
  return [
    once
      ? `${ONCE_LEAD}, in this conversation. ${UNATTENDED}`
      : `Scheduled run of the Knowledge scribe "${SCRIBE_TITLE}". ${UNATTENDED}`,
    "",
    ...(once ? [`${PURPOSE} The ${SKILL} skill does the work.`, ""] : []),
    "Settings:",
    ...settings(setup).map((line) => `- ${line}`),
    "",
    "Steps:",
    ...numbered([
      `${ACCESS} ${FIX}`,
      once ? WORK : `${WORK} This run can't change automations: if its setup looks broken, say a repair is needed.`,
      once
        ? endStep("done", `one sentence with counts: ${COUNTS}`)
        : endStep("on", `one sentence with counts: ${COUNTS}`),
    ]),
    "",
    FAILED,
  ].join("\n");
}
