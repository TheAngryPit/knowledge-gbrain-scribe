import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { afterEach } from "vitest";
import { fakeKnowledge, sha, type Json } from "./fake-knowledge.js";

export { sha, type Json };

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

/** A fake GBrain brain: list_pages in keyset order and get_page, whole or in windows. */
export function fakeBrain(name: string, pages: Page[]) {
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
  const calls = { list: [] as Json[], get: [] as Json[] };
  const list = async (args: Json) => {
    calls.list.push(args);
    const after = rows().filter(
      (row) =>
        !args.updated_after ||
        row.updated_at_iso > args.updated_after ||
        (row.updated_at_iso === args.updated_after && row.slug > args.updated_after_slug),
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
  const get = async (args: Json) => {
    calls.get.push(args);
    const page = pages.find((entry) => entry.slug === args.slug);
    if (!page || page.slug === "gone/page") {
      return { isError: true, content: [{ type: "text", text: "page not found" }] };
    }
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
  const handle = (tool: string, method: string, call: (args: Json) => Promise<unknown>) =>
    Object.assign((args: Json) => call(args), {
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

/** A Code Mode guest world around the program: fake brains, a fake Knowledge vault and a session store. */
export function makeWorld(base: string, brains: ReturnType<typeof fakeBrain>[], sessionStore = true) {
  const workspace = path.join(base, "workspace");
  mkdirSync(workspace);
  const knowledge = fakeKnowledge(workspace);
  const log: { tool: string; input: Json }[] = [];
  const call = (name: string) => async (input: Json): Promise<Json> => {
    log.push({ tool: name, input: structuredClone(input) });
    const tool = knowledge.tools[name];
    if (!tool) throw new Error(`${name} is not a Knowledge tool`);
    return structuredClone(tool(structuredClone(input)));
  };
  const saved = new Map<string, unknown>();
  const context: Json = {
    TextEncoder,
    Date,
    Math,
    catalog: {
      search: async (query: string) => [
        ...brains.map((brain) => brain.handles[query as "list_pages"]).filter(Boolean),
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
    ...(sessionStore
      ? {
          store: async (key: string, value: unknown) => void saved.set(key, structuredClone(value)),
          load: async (key: string) => saved.get(key),
        }
      : {}),
    skills: {
      read: async (name: string) =>
        `Skill location: ${skillDir}/SKILL.md\nResolve relative paths.\n\n---\nname: ${name}\n`,
    },
    exec: async ({ command }: { command: string }) => {
      const result = spawnSync("bash", ["-c", command], {
        cwd: workspace,
        encoding: "utf8",
        env: { ...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH}` },
      });
      const aggregated = (result.stdout ?? "") + (result.stderr ?? "");
      return aggregated.length > 1200 && !/^cat /.test(command)
        ? { status: "completed", exitCode: result.status, aggregated: aggregated.slice(0, 1200), tokenjuice: { compacted: true } }
        : { status: "completed", exitCode: result.status, aggregated };
    },
    write: async ({ path: file, content }: { path: string; content: string }) => {
      const target = path.resolve(workspace, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content);
      return { ok: true };
    },
  };
  for (const name of knowledge.names.filter((entry) => !ONLY_VIA_CATALOG.has(entry))) {
    context[name] = call(name);
  }
  vm.createContext(context);
  const gbrainImport: (params: Json) => Promise<Json> = loadProgram(context, "gbrain-import.js", "gbrainImport");
  const records = async (filter: Json = {}) => {
    const found: Json[] = [];
    for (let offset: number | null = 0; offset !== null; ) {
      const page: Json = await call("knowledge_records")({ ...filter, limit: 100, offset });
      found.push(...page.records);
      offset = page.nextOffset ?? null;
    }
    return found;
  };
  return {
    log,
    tool: (name: string, input: Json) => call(name)(input),
    records,
    run: async (params: Json): Promise<Json> => {
      saved.clear();
      return structuredClone(await gbrainImport({ workDir: "work", ...params }));
    },
    resume: async (params: Json): Promise<Json> => structuredClone(await gbrainImport(params)),
    sha256: loadProgram(context, "gbrain-import.js", "sha256") as (text: string) => string,
    load: (file: string, entry: string): ((params?: Json) => Promise<Json>) => loadProgram(context, file, entry),
  };
}
