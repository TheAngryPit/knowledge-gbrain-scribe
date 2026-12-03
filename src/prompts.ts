export const SCRIBE_TITLE = "Learn from GBrain";
export const SCRIBE_LABEL = `Scribe · ${SCRIBE_TITLE}`;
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
  /** Absent reads every brain the agent is connected to. */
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
const listWords = (items: readonly string[]) =>
  items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : (items[0] ?? "none");

function settings(setup: Setup) {
  const ongoing = setup.mode === "ongoing";
  return [
    ...(ongoing
      ? [
          `Runs one after another while pages remain, then hourly (cron \`${SCHEDULE}\`, time zone ${setup.timezone}).`,
        ]
      : ["Runs once, now, in this turn. Nothing is scheduled."]),
    `GBrain pages: ${SINCE_WORDS[setup.since]}.`,
    ...(setup.brains ? [`GBrain brains: ${listWords(setup.brains)}.`] : []),
    ...(ongoing
      ? [
          `Each run: read ${PAGES_PER_RUN} pages with the model; the rest is imported in code.`,
          `When no page is left: ask for this automation's next check in ${IDLE_CHECK} (automations tool, action \`next_check\`, in \`${IDLE_CHECK}\`).`,
        ]
      : []),
  ];
}

function runMessage(setup: Setup) {
  const lines = settings({ ...setup, mode: "ongoing" }).slice(1);
  return [
    `Scheduled run of the Knowledge scribe "${SCRIBE_TITLE}". ${UNATTENDED}`,
    "",
    "Settings:",
    ...lines.map((line) => `- ${line}`),
    "",
    "Steps:",
    ...numbered([
      `${ACCESS} ${FIX}`,
      `${WORK} This run can't change automations: if its setup looks broken, say a repair is needed.`,
      endStep("on", `one sentence with counts: ${COUNTS}`),
    ]),
    "",
    FAILED,
  ].join("\n");
}

const AUTOMATION_STEPS = [
  `With the automations tool, list automations for this agent (pass \`agentId\` from Runtime), including disabled ones, and take those with declaration key \`${DECLARATION_KEY}\` whose recorded \`owner.agentId\` is this agent's ID from Runtime. Leave any with another or missing owner agent unchanged; never remove another agent's automation. Remove each one owned by another conversation, noting whether it was paused. If this conversation owns one whose session target is not \`${SESSION_TARGET}\`, update its session target to \`${SESSION_TARGET}\`.`,
  [
    "Add the automation with the automations tool:",
    "- agent: this agent's ID from Runtime",
    `- name: Knowledge scribe · ${SCRIBE_TITLE}`,
    `- declaration key: \`${DECLARATION_KEY}\``,
    "- schedule: the cron expression and time zone in the settings",
    `- session target: \`${SESSION_TARGET}\`, so each run starts in a fresh session of this conversation`,
    "- payload: an agent turn whose message is the run message below, exactly as written inside the fence",
    `- pacing: \`{"max":"${IDLE_CHECK}"}\``,
    "- delivery: none; failure alert after 2 failed runs",
    "Adding with an existing declaration key updates this conversation's automation in place. Pass `enabled: false` only when a removed automation was paused and this conversation had none, so the pause carries over. Otherwise leave `enabled` out: never turn on a paused automation.",
  ].join("\n"),
  `Get the automation and check that its session target is \`${SESSION_TARGET}\` and its session key is this conversation's.`,
];

/** The message the page sends to start the scribe. Never includes vault content. */
export function setupPrompt(setup: Setup) {
  const lines = settings(setup).map((line) => `- ${line}`);
  if (setup.mode === "once") {
    return [
      `Run the Knowledge scribe "${SCRIBE_TITLE}" once, in this conversation. ${UNATTENDED}`,
      "",
      `${PURPOSE} The ${SKILL} skill does the work.`,
      "",
      "Settings:",
      ...lines,
      "",
      "Steps:",
      ...numbered([
        `${ACCESS} ${FIX}`,
        WORK,
        endStep("done", `one sentence with counts: ${COUNTS}`),
      ]),
      "",
      FAILED,
    ].join("\n");
  }
  return [
    `Set up the Knowledge scribe "${SCRIBE_TITLE}" in this conversation. ${UNATTENDED}`,
    "",
    `${PURPOSE} The ${SKILL} skill does the work on each run.`,
    "",
    "Settings:",
    ...lines,
    "",
    "Steps:",
    ...numbered([
      `${ACCESS} ${FIX}`,
      ...AUTOMATION_STEPS,
      "Don't start a run from this turn: a run started here is skipped when the turn ends. The scheduler starts the first run within a minute.",
      `Report the automation's ID and next run time. ${endStep("on", "one sentence: the automation and its next run")}`,
    ]),
    "",
    FAILED,
    "",
    "Run message:",
    "",
    "```text",
    runMessage(setup),
    "```",
  ].join("\n");
}
