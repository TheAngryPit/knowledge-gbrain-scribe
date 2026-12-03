import {
  AUTOMATION_NAME,
  DECLARATION_KEY,
  GBRAIN_TOOLS,
  IDLE_CHECK,
  ONCE_LEAD,
  SCHEDULE,
  SCRIBE_LABEL,
  SESSION_TARGET,
  runPrompt,
  type Setup,
} from "./prompts.js";

/** The slice of the Control UI host these reads and writes use. */
export type Gateway = {
  request: <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T>;
};
export type ScribeHost = Gateway & {
  sessions: {
    create: (params: {
      agentId: string;
      displayName: string;
      surface: "plugin-dock";
    }) => Promise<string | null>;
  };
};

export type ScribeState = "not-started" | "starting" | "on" | "attention" | "paused" | "failing" | "done";

export type ScribeSession = {
  key: string;
  sessionId?: string;
  archived?: boolean;
  status?: string;
};

export type ScribeJob = {
  id: string;
  enabled: boolean;
  configRevision?: string;
  sessionKey?: string;
  sessionTarget?: string;
  schedule?: { expr?: string; tz?: string };
  scheduledToolPolicy?: { mode?: string };
  state: {
    nextRunAtMs?: number;
    runningAtMs?: number;
    lastRunAtMs?: number;
    lastRunStatus?: "ok" | "error" | "skipped";
    lastError?: string;
    consecutiveErrors?: number;
    autoDisabled?: { reason: string };
  };
};

export type StatusLine = { state: "on" | "done" | "failed" | "needs-attention"; summary: string };

export type ScribeView = {
  state: ScribeState;
  session?: ScribeSession;
  job?: ScribeJob;
  status?: StatusLine;
  sent?: number;
};

export type Brains = { known: false; pending?: string[] } | { known: true; names: string[]; unconfirmed?: true };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const STATUS_LINE =
  /^scribe status\s*:\s*(on|done|failed|needs[ -]attention)\b\s*(?:[—–:-]+\s*)?(.*)$/i;

/** The last `Scribe status:` line of a reply; markdown emphasis and quote marks are ignored. */
export function statusFromText(text: string): StatusLine | undefined {
  for (const line of text.split("\n").toReversed()) {
    const match = STATUS_LINE.exec(
      line
        .replace(/[*`>]/g, "")
        .trim()
        .replace(/^_+|_+$/g, ""),
    );
    if (match) {
      const state = match[1]?.toLowerCase().replace(" ", "-");
      if (state === "on" || state === "done" || state === "failed" || state === "needs-attention") {
        return { state, summary: (match[2] ?? "").trim() };
      }
    }
  }
  return undefined;
}

function messageText(message: unknown): string {
  if (!isRecord(message)) return "";
  const content = message.content ?? message.text;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
      .join("\n");
  }
  return "";
}

const PENDING_NOTICES = new Set(["mcp-not-yet-connected", "mcp-not-yet-listed", "mcp-stale-catalog"]);
const BRAIN_SESSIONS = 4;

type EffectiveTools = {
  groups?: { tools?: { source?: string; mcpServer?: string; mcpToolName?: string }[] }[];
  notices?: { id?: string; servers?: unknown }[];
};

/**
 * Servers whose tools include both `list_pages` and `get_page`, merged over the sessions most likely to have
 * connected them: the scribe conversation, the agent's main session, then its newest ones.
 */
export async function findBrains(host: Gateway, agentId: string, scribeKey?: string): Promise<Brains> {
  const recent = await host
    .request<{ sessions?: { key?: unknown }[] }>("sessions.list", { agentId, limit: 3 })
    .catch(() => undefined);
  const keys = [
    ...new Set(
      [scribeKey, `agent:${agentId}:main`, ...(recent?.sessions ?? []).map((row) => row.key)].filter(
        (key): key is string => typeof key === "string",
      ),
    ),
  ].slice(0, BRAIN_SESSIONS);
  const reads = (
    await Promise.all(
      keys.map((sessionKey) =>
        host.request<EffectiveTools>("tools.effective", { agentId, sessionKey }).catch(() => undefined),
      ),
    )
  ).filter((read): read is EffectiveTools => read !== undefined);
  if (!reads.length) return { known: false };
  const byServer = new Map<string, Set<string>>();
  const pending = new Set<string>();
  let waiting = false;
  for (const read of reads) {
    for (const tool of (read.groups ?? []).flatMap((group) => group.tools ?? [])) {
      if (tool.source === "mcp" && tool.mcpServer && tool.mcpToolName) {
        byServer.set(tool.mcpServer, (byServer.get(tool.mcpServer) ?? new Set()).add(tool.mcpToolName));
      }
    }
    for (const notice of read.notices ?? []) {
      if (notice.id && PENDING_NOTICES.has(notice.id)) {
        waiting = true;
        if (Array.isArray(notice.servers)) {
          for (const server of notice.servers) if (typeof server === "string") pending.add(server);
        }
      }
    }
  }
  const names = [...byServer]
    .filter(([, tools]) => GBRAIN_TOOLS.every((tool) => tools.has(tool)))
    .map(([server]) => server)
    .toSorted();
  // External constraint: MCP servers connect on an agent's first use, so a session lists their tools only after a run.
  if (!names.length && waiting) {
    return pending.size ? { known: true, names: [...pending].toSorted(), unconfirmed: true } : { known: false, pending: [] };
  }
  return { known: true, names };
}

const isScribeJob = (row: unknown): row is ScribeJob =>
  isRecord(row) &&
  typeof row.id === "string" &&
  row.declarationKey === DECLARATION_KEY &&
  isRecord(row.state);

async function findJobs(host: Gateway, agentId: string) {
  const jobs: ScribeJob[] = [];
  for (let offset: number | null = 0, page = 0; offset !== null && page < 10; page++) {
    const result: { jobs?: unknown[]; nextOffset?: number | null; hasMore?: boolean } =
      await host.request("cron.list", { agentId, includeDisabled: true, limit: 200, offset });
    for (const job of result?.jobs ?? []) {
      if (isScribeJob(job)) jobs.push(job);
    }
    offset = result?.hasMore && typeof result.nextOffset === "number" ? result.nextOffset : null;
  }
  return jobs;
}

const jobConversationKey = (job: ScribeJob) =>
  job.sessionTarget?.startsWith("session:")
    ? job.sessionTarget.slice("session:".length)
    : job.sessionTarget === SESSION_TARGET
      ? job.sessionKey
      : undefined;

const asSession = (row: unknown): row is ScribeSession =>
  isRecord(row) && typeof row.key === "string";

async function findSession(host: Gateway, agentId: string, jobs: ScribeJob[]) {
  const keys = [...new Set(jobs.flatMap((job) => jobConversationKey(job) ?? []))];
  if (keys.length) {
    const rows = await Promise.all(
      keys.map((key) =>
        host.request<{ session?: unknown }>("sessions.describe", { key }).then((r) => r?.session),
      ),
    );
    const found = rows.filter(asSession);
    return found.find((row) => !row.archived) ?? found[0];
  }
  const result = await host.request<{ sessions?: unknown[] }>("sessions.list", {
    agentId,
    search: SCRIBE_LABEL,
    archived: "all",
    limit: 20,
  });
  const found = (result?.sessions ?? []).filter(
    (row): row is ScribeSession => asSession(row) && "displayName" in row && row.displayName === SCRIBE_LABEL,
  );
  return found.find((row) => !row.archived) ?? found[0];
}

const ENDED_WITHOUT_STATUS = new Set(["done", "failed", "interrupted", "killed", "timeout"]);

export function deriveState(input: {
  session?: ScribeSession;
  job?: ScribeJob;
  status?: StatusLine;
  setupSent: boolean;
}): ScribeState {
  const { session, job, status, setupSent } = input;
  if (!session || session.archived) return job ? "failing" : "not-started";
  if (job) {
    if (job.state.autoDisabled) return "failing";
    if (!job.enabled) return "paused";
    if (status?.state === "failed") return "failing";
    if ((job.state.consecutiveErrors ?? 0) > 0 || job.state.lastRunStatus === "error") return "failing";
    if (!status && (job.state.runningAtMs || !job.state.lastRunAtMs)) return "starting";
    return status?.state === "needs-attention" ? "attention" : "on";
  }
  if (!status) {
    if (!setupSent) return "not-started";
    return session.status && ENDED_WITHOUT_STATUS.has(session.status) ? "failing" : "starting";
  }
  if (status.state === "done") return "done";
  return status.state === "on" ? "not-started" : "failing";
}

const isUser = (message: unknown) => isRecord(message) && message.role === "user";
const messageTime = (message: unknown) =>
  isRecord(message) && typeof message.timestamp === "number" ? message.timestamp : undefined;

function lastStatus(messages: unknown[], after: number) {
  for (let i = messages.length - 1; i > after; i--) {
    const message = messages[i];
    if (isRecord(message) && message.role === "assistant") {
      const status = statusFromText(messageText(message));
      if (status) return { status, at: messageTime(message) };
    }
  }
  return undefined;
}

async function latestRunResult(host: Gateway, job: ScribeJob, conversationKey: string, agentId: string) {
  if (!job.state.lastRunAtMs) return undefined;
  const runs = await host
    .request<{ entries?: unknown[] }>("cron.runs", {
      agentId,
      scope: "job",
      id: job.id,
      limit: 1,
      sortDir: "desc",
      view: "summary",
    })
    .catch(() => undefined);
  const run = runs?.entries?.[0];
  if (!isRecord(run)) return undefined;
  const at = typeof run.ts === "number" ? run.ts : typeof run.runAtMs === "number" ? run.runAtMs : 0;
  const summarized = typeof run.summary === "string" ? statusFromText(run.summary) : undefined;
  if (summarized) return { status: summarized, at };
  if (typeof run.runId !== "string" || run.sessionKey === conversationKey) return undefined;
  const history = await host
    .request<{ messages?: unknown[] }>("cron.history", { id: job.id, runId: run.runId, limit: 20 })
    .catch(() => undefined);
  const found = lastStatus(history?.messages ?? [], -1);
  return found && { status: found.status, at };
}

export async function loadScribe(host: Gateway, agentId: string): Promise<ScribeView> {
  const jobs = await findJobs(host, agentId);
  const session = await findSession(host, agentId, jobs);
  const job = jobs.find((entry) => session && jobConversationKey(entry) === session.key) ?? jobs[0];
  const history = session
    ? await host
        .request<{ messages?: unknown[] }>("chat.history", { sessionKey: session.key, agentId, limit: 100 })
        .catch(() => undefined)
    : undefined;
  const messages = history?.messages ?? [];
  const sentIndex = messages.findLastIndex(isUser);
  const ranOnce = sentIndex >= 0 && messageText(messages[sentIndex]).startsWith(ONCE_LEAD);
  const chatCounts = job ? !ranOnce : ranOnce;
  const chat = chatCounts ? lastStatus(messages, sentIndex) : undefined;
  let status = chat?.status;
  const run = job && session ? await latestRunResult(host, job, session.key, agentId) : undefined;
  const chatTimes = chatCounts ? [chat?.at, messageTime(messages[sentIndex])].filter((at) => at !== undefined) : [];
  if (run && (!chatTimes.length || run.at > Math.max(...chatTimes))) status = run.status;
  const view: ScribeView = {
    state: deriveState({ session, job, status, setupSent: ranOnce }),
  };
  const sent = messages.filter(isUser).length;
  return Object.assign(view, session && { session, sent }, job && { job }, status && { status });
}

async function conversation(host: ScribeHost, agentId: string, existing?: ScribeSession) {
  if (existing) {
    if (existing.archived) {
      await host.request("sessions.patch", {
        key: existing.key,
        agentId,
        archived: false,
        ...(existing.sessionId ? { expectedSessionId: existing.sessionId } : {}),
      });
    }
    return existing.key;
  }
  const key = await host.sessions.create({ agentId, displayName: SCRIBE_LABEL, surface: "plugin-dock" });
  if (!key) throw new Error("The scribe conversation could not be created.");
  return key;
}

const revisionOf = (job: ScribeJob) =>
  job.configRevision ? { expectedConfigRevision: job.configRevision } : {};

/**
 * Find or create the scribe conversation, then start in it. Learn once sends the run prompt there.
 * Keep learning declares the one automation from here, as the bundled Knowledge scribes do, and runs it now.
 */
export async function startScribe(
  host: ScribeHost,
  agentId: string,
  setup: Setup,
  existing: ScribeSession | undefined,
  attempt: string,
) {
  const sessionKey = await conversation(host, agentId, existing);
  const message = runPrompt(setup);
  if (setup.mode === "once") {
    await host.request("chat.send", {
      sessionKey,
      agentId,
      message,
      idempotencyKey: `${DECLARATION_KEY}:${sessionKey}:${attempt}`,
    });
    return sessionKey;
  }
  const jobs = await findJobs(host, agentId);
  const kept = jobs.find(
    (job) => jobConversationKey(job) === sessionKey && job.scheduledToolPolicy?.mode !== "account",
  );
  for (const job of jobs.filter((job) => job !== kept)) {
    await host.request("cron.remove", { id: job.id, ...revisionOf(job) });
  }
  const schedule = { kind: "cron", expr: SCHEDULE, tz: setup.timezone };
  const payload = { kind: "agentTurn", message };
  const pacing = { max: IDLE_CHECK };
  let id = kept?.id;
  if (kept) {
    await host.request("cron.update", {
      id: kept.id,
      patch: { name: AUTOMATION_NAME, sessionKey, sessionTarget: SESSION_TARGET, enabled: true, schedule, pacing, payload },
      ...revisionOf(kept),
    });
  } else {
    const added = await host.request("cron.add", {
      delivery: { mode: "none" },
      failureAlert: { after: 2 },
      name: AUTOMATION_NAME,
      sessionKey,
      sessionTarget: SESSION_TARGET,
      enabled: true,
      schedule,
      pacing,
      agentId,
      declarationKey: DECLARATION_KEY,
      payload: { toolsAllow: ["*"], ...payload },
    });
    const job = isRecord(added) ? added.job : undefined;
    id = isRecord(job) && typeof job.id === "string" ? job.id : undefined;
  }
  if (!id) throw new Error("The automation could not be created.");
  await runNow(host, { id });
  return sessionKey;
}

export type KnowledgePlugin = "on" | "off" | "unknown";

/** Whether the bundled Knowledge plugin is enabled, from the plugin inventory (`plugins.list`, operator.read). */
export async function findKnowledge(host: Gateway): Promise<KnowledgePlugin> {
  const list = await host.request<{ plugins?: unknown[] }>("plugins.list", {}).catch(() => undefined);
  const row = list?.plugins?.find((plugin) => isRecord(plugin) && plugin.id === "knowledge");
  if (!isRecord(row) || typeof row.enabled !== "boolean") return "unknown";
  return row.enabled ? "on" : "off";
}

const RUN_REFUSALS: Record<string, string> = {
  stopped: "the scheduler is stopped",
  disabled: "the automation is disabled",
  ownerless: "the automation lost its owner; start Learn from GBrain again",
  "invalid-spec": "its schedule is invalid; start Learn from GBrain again",
};

/** Run the automation now; rejects unless the scheduler queued or ran it, or one is running. */
export async function runNow(host: Gateway, job: Pick<ScribeJob, "id">) {
  const answer = await host.request("cron.run", { id: job.id, mode: "force" });
  if (isRecord(answer) && (answer.enqueued === true || answer.ran === true || answer.reason === "already-running")) {
    return;
  }
  const reason = isRecord(answer) && typeof answer.reason === "string" ? answer.reason : "";
  throw new Error(`The run did not start: ${(RUN_REFUSALS[reason] ?? reason) || "not accepted"}.`);
}

export const setPaused = (host: Gateway, job: ScribeJob, paused: boolean) =>
  host.request("cron.update", {
    id: job.id,
    patch: { enabled: !paused },
    ...revisionOf(job),
  });

export const turnOff = (host: Gateway, job: ScribeJob) =>
  host.request("cron.remove", { id: job.id, ...revisionOf(job) });
