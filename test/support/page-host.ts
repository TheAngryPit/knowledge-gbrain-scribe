import { parseHTML } from "linkedom";
import type { PageHost } from "../../src/control-ui.js";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, { document: dom.document });

const ADMIN_METHODS = new Set(["cron.update", "cron.remove", "cron.run", "cron.add"]);

export type Handlers = Record<string, (params: Record<string, unknown>) => unknown>;
export type Call = { method: string; params: Record<string, unknown> };

export function makeHost(handlers: Handlers, connection: { canWrite: boolean; canAdmin: boolean }) {
  const calls: Call[] = [];
  const listeners = new Map<string, () => void>();
  function request<T>(method: string, params?: Record<string, unknown>): Promise<T>;
  async function request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    calls.push({ method, params });
    if (ADMIN_METHODS.has(method) && !connection.canAdmin) throw new Error("missing scope: operator.admin");
    const handler = handlers[method];
    if (!handler) throw new Error(`unexpected ${method}`);
    return handler(params);
  }
  const host: PageHost = {
    request,
    sessions: { create: async () => "agent:main:scribe" },
    redact: (text) => text,
    locale: "en-US",
    connection,
    agents: { selectedId: "main", defaultId: "main", rows: [{ id: "main", name: "Main" }] },
    onEvent: (event, listener) => {
      listeners.set(event, listener);
      return () => void listeners.delete(event);
    },
  };
  return { host, calls, listeners };
}

export function newContainer() {
  const container = document.createElement("div");
  document.body.append(container);
  return container;
}

export async function flush() {
  for (let i = 0; i < 400; i++) await Promise.resolve();
}
