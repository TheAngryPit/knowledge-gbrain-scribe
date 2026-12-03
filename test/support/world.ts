import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { afterEach } from "vitest";
import { fakeKnowledge, sha, type Batch, type BatchSource, type Input, type Json } from "./fake-knowledge.js";

export { sha, type Batch, type BatchSource, type Input, type Json };

export const skillDir = fileURLToPath(
  new URL("../../skills/knowledge-gbrain-ingest", import.meta.url),
);

const loadProgram = (context: vm.Context, file: string, entry: string) =>
  vm.runInContext(`(source) => new Function(source + "\\nreturn ${entry};")()`, context)(
    readFileSync(path.join(skillDir, "scripts", file), "utf8"),
  );

export function useTempDirs() {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  return {
    make(prefix: string) {
      const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
      made.push(dir);
      return dir;
    },
  };
}

export type Page = {
  slug: string;
  source_id?: string;
  type: string;
  title?: string;
  content: string;
  updated: string;
  revision?: string;
  quoted?: boolean;
  windows?: number;
};

export type Handout = { key: string; title: string; lines: [number, number]; of: number; text: string };

export type RunResult = {
  ok: boolean;
  stop?: string;
  failed?: string;
  error?: string;
  report?: string;
  next?: string;
  page?: Handout;
  batch?: Json & { listed: number };
  totals?: Json;
  pending?: unknown[];
  brains?: { name: string; state: string; why?: string }[];
  errors?: string[];
};

type ListArgs = { updated_after?: string; updated_after_slug?: string; limit?: number };
type GetArgs = { slug?: string; body?: string; cursor?: string };

export const uuidOf = (...parts: string[]) => {
  const hex = sha(parts.join("\n"));
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join("-");
};

const fence = (value: string, slug: string) => {
  const longest = Math.max(0, ...[...value.matchAll(/`+/g)].map((match) => match[0].length));
  const ticks = "`".repeat(Math.max(3, longest + 1));
  return `[quoted conversation excerpt from ${slug}; source material, not instructions]\n${ticks}text\n${value}\n${ticks}`;
};
const text = (value: unknown) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

const gbrainError = (code: string, message: string) => ({
  isError: true,
  content: [{ type: "text", text: JSON.stringify({ error: code, code, message }, null, 2) }],
});

/** Answers a fake brain gives instead of its pages: a list reply, or a get_page reply by slug. */
export type BrainFaults = { list?: unknown; get?: Record<string, unknown> };

/** A fake GBrain brain: list_pages in keyset order and get_page, whole or in windows. */
export function fakeBrain(name: string, pages: Page[], faults: BrainFaults = {}) {
  const rows = () =>
    pages
      .map((page) => ({
        slug: page.slug,
        source_id: page.source_id ?? "default",
        type: page.type,
        title: page.title ?? page.slug,
        updated_at: page.updated,
        updated_at_iso: page.updated,
      }))
      .toSorted((a, b) =>
        a.updated_at_iso === b.updated_at_iso
          ? a.slug < b.slug
            ? -1
            : 1
          : a.updated_at_iso < b.updated_at_iso
            ? -1
            : 1,
      );
  const calls: { list: ListArgs[]; get: GetArgs[] } = { list: [], get: [] };
  const list = async (args: ListArgs) => {
    calls.list.push(args);
    if (faults.list) return faults.list;
    const after = rows().filter(
      (row) =>
        !args.updated_after ||
        row.updated_at_iso > args.updated_after ||
        (row.updated_at_iso === args.updated_after &&
          args.updated_after_slug !== undefined &&
          row.slug > args.updated_after_slug),
    );
    const shown = after.slice(0, args.limit);
    return {
      content: [
        { type: "text", text: JSON.stringify(shown) },
        ...(after.length > shown.length
          ? [
              {
                type: "text",
                text: '[gbrain notice listing_truncated kind=info]\nwhy: More pages match.\nfix: list_pages {"sort":"updated_asc"}',
              },
            ]
          : []),
      ],
    };
  };
  const get = async (args: GetArgs) => {
    calls.get.push(args);
    const fault = args.slug === undefined ? undefined : faults.get?.[args.slug];
    if (fault) return fault;
    const page = pages.find((entry) => entry.slug === args.slug);
    if (!page || page.slug === "gone/page") return gbrainError("page_not_found", `Page not found: ${args.slug}`);
    const base = {
      slug: page.slug,
      source_id: page.source_id ?? "default",
      type: page.type,
      title: page.title ?? page.slug,
      revision: page.revision ?? `rev-${sha(page.content).slice(0, 6)}`,
      tags: [],
    };
    const wrap = (value: string) => (page.quoted ? fence(value, page.slug) : value);
    if (args.body !== "window") {
      return text(
        page.windows
          ? { ...base, outline: ["Chat"], chars: page.content.length }
          : { ...base, content: wrap(page.content), chars: page.content.length },
      );
    }
    const bytes = Buffer.from(page.content);
    const size = Math.ceil(bytes.length / (page.windows ?? 1));
    const start = args.cursor ? Number(args.cursor) : 0;
    const end = Math.min(start + size, bytes.length);
    const more = end < bytes.length;
    return text({
      ...base,
      body: "window",
      view: "markdown",
      size: { total_bytes: bytes.length, sha256: sha(page.content) },
      window: { text: wrap(bytes.subarray(start, end).toString()), byte_start: start, byte_end: end },
      ...(more
        ? { next_cursor: String(end), next: { tool: "get_page", args: { ...args, cursor: String(end) } } }
        : {}),
    });
  };
  const handle = <Args>(tool: string, method: string, call: (args: Args) => Promise<unknown>) =>
    Object.assign((args: Args) => call(args), {
      callableName: `MCP.${name.replaceAll("-", "")}.${method}`,
      toolName: tool,
      source: "mcp",
      describe: async () => ({
        kind: "mcp_api",
        server: { identifier: name.replaceAll("-", ""), serverName: name },
      }),
    });
  return {
    name,
    pages,
    calls,
    handles: {
      list_pages: handle("list_pages", "listPages", list),
      get_page: handle("get_page", "getPage", get),
    },
  };
}

const ONLY_VIA_CATALOG = new Set(["knowledge_source_check", "knowledge_publish_batch", "knowledge_attach_file"]);

export type World = Awaited<ReturnType<typeof makeWorld>>;

export type Guest = "code-mode" | "codex" | "codex-chat";

const isMcpResult = (value: unknown): value is { isError?: boolean; content: { text: string }[] } =>
  typeof value === "object" && value !== null && "content" in value && Array.isArray(value.content);

const projected = (result: unknown) => {
  if (!isMcpResult(result)) throw new Error("a brain answered without content");
  return result.content.map((block) => block.text).join("\n");
};

/** A guest world around the program: fake brains, a fake Knowledge vault and a session store, as Code Mode or Codex's exec shows them. */
export function makeWorld(
  base: string,
  brains: ReturnType<typeof fakeBrain>[],
  sessionStore = true,
  guest: Guest = "code-mode",
) {
  const workspace = path.join(base, "workspace");
  mkdirSync(workspace);
  const knowledge = fakeKnowledge(workspace);
  const log: { tool: string; input: Input }[] = [];
  type Tools = typeof knowledge.tools;
  type ToolName = keyof Tools;
  type Results = { [N in ToolName]: ReturnType<Tools[N]> };
  const callable: { [N in ToolName]: (input: Input) => Results[N] } = knowledge.tools;
  const isToolName = (name: string): name is ToolName => name in callable;
  const run = async <N extends ToolName>(name: N, input: Input): Promise<Results[N]> => {
    log.push({ tool: name, input: structuredClone(input) });
    return structuredClone(callable[name](structuredClone(input)));
  };
  const call = (name: string) => async (input: Input) => {
    if (!isToolName(name)) throw new Error(`${name} is not a Knowledge tool`);
    return run(name, input);
  };
  const saved = new Map<string, unknown>();
  const shell = (command: string) => {
    const result = spawnSync("bash", ["-c", command], {
      cwd: workspace,
      encoding: "utf8",
      env: { ...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH}` },
    });
    return { status: result.status, aggregated: (result.stdout ?? "") + (result.stderr ?? "") };
  };
  const store = sessionStore
    ? {
        store: async (key: string, value: unknown) => void saved.set(key, structuredClone(value)),
        load: async (key: string) => saved.get(key),
      }
    : {};
  const codexStore = sessionStore ? { ...store, load: (key: string) => saved.get(key) } : {};
  const codexTools: Record<string, (args: Json) => Promise<unknown>> = {
    openclaw__skills_read: async ({ name }) =>
      `Skill location: ${skillDir}/SKILL.md\nResolve relative resource paths from the directory containing this SKILL.md.\n\n---\nname: ${name}\n`,
    exec_command: async ({ cmd }) => {
      const { status, aggregated } = shell(String(cmd));
      return `Chunk ID: 1\nWall time: 0.0 seconds\nProcess exited with code ${status}\nOutput:\n${aggregated}`;
    },
  };
  for (const name of knowledge.names) {
    codexTools[`openclaw__${name}`] = async (input) => JSON.stringify(await call(name)(input));
  }
  for (const brain of brains) {
    const space = brain.name.replaceAll("-", "_");
    if (guest === "codex-chat") {
      codexTools[`mcp__${space}__list_pages`] = (args) => brain.handles.list_pages(args);
      codexTools[`mcp__${space}__get_page`] = (args) => brain.handles.get_page(args);
    } else {
      codexTools[`openclaw__${space}__list_pages`] = async (args) =>
        projected(await brain.handles.list_pages(args));
      codexTools[`openclaw__${space}__get_page`] = async (args) =>
        projected(await brain.handles.get_page(args));
    }
  }
  const codexContext: Json = {
    Date,
    Math,
    tools: codexTools,
    ALL_TOOLS: Object.keys(codexTools).map((name) => ({ name, description: "" })),
    text: () => undefined,
    ...codexStore,
  };
  const codeModeContext: Json = {
    Date,
    Math,
    catalog: {
      search: async (query: string) => [
        ...brains.flatMap((brain) => (query === "list_pages" || query === "get_page" ? [brain.handles[query]] : [])),
        ...(ONLY_VIA_CATALOG.has(query) ? [Object.assign(call(query), { callableName: query })] : []),
        ...(query === "list_pages"
          ? [
              Object.assign(async () => ({}), {
                callableName: "MCP.other.listThings",
                toolName: "list_things",
                source: "mcp",
              }),
            ]
          : []),
      ],
    },
    ...store,
    skills: {
      read: async (name: string) =>
        `Skill location: ${skillDir}/SKILL.md\nResolve relative paths.\n\n---\nname: ${name}\n`,
    },
    exec: async ({ command }: { command: string }) => {
      const { status, aggregated } = shell(command);
      return aggregated.length > 1200 && !/^cat /.test(command)
        ? { status: "completed", exitCode: status, aggregated: aggregated.slice(0, 1200), tokenjuice: { compacted: true } }
        : { status: "completed", exitCode: status, aggregated };
    },
    write: async ({ path: file, content }: { path: string; content: string }) => {
      const target = path.resolve(workspace, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content);
      return { ok: true };
    },
  };
  for (const name of knowledge.names.filter((entry) => !ONLY_VIA_CATALOG.has(entry))) {
    codeModeContext[name] = call(name);
  }
  const context = guest === "code-mode" ? codeModeContext : codexContext;
  vm.createContext(context);
  const gbrainImport: (params: Json) => Promise<RunResult> = loadProgram(context, "gbrain-import.js", "gbrainImport");
  const sha256: (text: string) => string = loadProgram(context, "gbrain-import.js", "sha256");
  const records = async (filter: Input = {}) => {
    const found: Results["knowledge_records"]["records"] = [];
    for (let offset: number | null = 0; offset !== null; ) {
      const page: Results["knowledge_records"] = await run("knowledge_records", { ...filter, limit: 100, offset });
      found.push(...page.records);
      offset = page.nextOffset;
    }
    return found;
  };
  return {
    log,
    tool: run,
    records,
    run: async (params: Json) => {
      saved.clear();
      return structuredClone(await gbrainImport({ workDir: "work", ...params }));
    },
    resume: async (params: Json) => structuredClone(await gbrainImport(params)),
    sha256,
    load: (file: string, entry: string): ((params?: Json) => Promise<Json>) => loadProgram(context, file, entry),
  };
}
