import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

export type Json = Record<string, unknown>;

type Kind = "page" | "claim";
type Attachment = { path: string; sha256: string };
type ReceiptItem = { id: string; revision: number; hash: string };
export type BatchSource = { provider?: string; key: string; sha256: string };
type Want = { id: string; expectedRevision?: number; expectedHash?: string; expectedDependencies?: string[] };

export type Input = Json & {
  id?: string;
  requestId?: string;
  title?: string;
  type?: string;
  body?: string;
  fields?: Json;
  dependencies?: string[];
  attachments?: Attachment[];
  source_page?: string;
  claim_kind?: string;
  occurred_at?: string;
  assertion_origin?: string;
  expectedRevision?: number;
  expectedHash?: string;
  query?: string;
  includeEvidence?: boolean;
  kind?: Kind;
  limit?: number;
  offset?: number;
  data?: string;
  filePath?: string;
  sha256?: string;
  key?: string;
  items?: Item[];
  source?: BatchSource;
  expectedPreviousRequestId?: string;
  records?: Want[];
  start?: number;
  end?: number;
  replacement?: string;
  startLine?: number;
};

export type Item = { key: string; kind: Kind; input: Input };
export type Batch = Input & { requestId: string; items: Item[] };

type Claim = Json & { claim_kind?: string; occurred_at?: string; assertion_origin?: string; source_page: string };

type Rec = {
  id: string;
  kind: Kind;
  title: string;
  type?: string;
  body: string;
  fields?: Json;
  dependencies: string[];
  attachments: Attachment[];
  claim?: Claim;
  revision: number;
  hash: string;
  withdrawn: boolean;
};

type Source = { sha256: string; requestId: string; items: ReceiptItem[] };
type PageReceipt = ReceiptItem & { state: string };
type BatchReceipt = { state: string; requestId: string; items: ReceiptItem[] };

export const sha = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");

const need = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error("the input lacks a required field");
  return value;
};

const hashOf = (rec: Omit<Rec, "hash" | "revision" | "withdrawn">) =>
  sha(JSON.stringify([rec.title, rec.body, rec.fields, rec.dependencies, rec.attachments, rec.claim]));

/** The slice of Knowledge's tools the GBrain guest programs call, over an in-memory vault. */
export function fakeKnowledge(workspace: string) {
  const records = new Map<string, Rec>();
  const sources = new Map<string, Source>();
  const pageReceipts = new Map<string, PageReceipt>();
  const batchReceipts = new Map<string, BatchReceipt>();
  const files = new Map<string, string>();
  let counter = 0;

  const live = (id: string) => {
    const rec = records.get(id);
    if (!rec || rec.withdrawn) throw new Error(`record ${id} not found`);
    return rec;
  };
  const checked = (input: Input) => {
    const rec = live(need(input.id));
    if (input.expectedRevision !== undefined && input.expectedRevision !== rec.revision) {
      throw new Error(`revision mismatch on ${rec.id}`);
    }
    if (input.expectedHash !== undefined && input.expectedHash !== rec.hash) {
      throw new Error(`hash mismatch on ${rec.id}`);
    }
    return rec;
  };
  const seal = (rec: Rec) => {
    rec.hash = hashOf(rec);
    return rec;
  };
  const create = (kind: Kind, input: Input, refs: Map<string, string>): Rec => {
    const resolve = (id: string) => (id.startsWith("@") ? (refs.get(id.slice(1)) ?? id) : id);
    const rec = seal({
      id: `rec-${++counter}`,
      kind,
      title: need(input.title),
      type: input.type,
      body: input.body ?? "",
      fields: input.fields,
      dependencies: (input.dependencies ?? []).map(resolve),
      attachments: input.attachments ?? [],
      ...(kind === "claim" ? { claim: { ...input, source_page: resolve(need(input.source_page)) } } : {}),
      revision: 1,
      hash: "",
      withdrawn: false,
    });
    records.set(rec.id, rec);
    return rec;
  };
  const receiptItem = (rec: Rec): ReceiptItem => ({ id: rec.id, revision: rec.revision, hash: rec.hash });
  const saveFile = (text: string) => {
    const digest = sha(text);
    files.set(digest, text);
    return { path: `evidence/${digest.slice(0, 12)}.md`, sha256: digest };
  };

  const implementation = {
    knowledge_status: () => ({ vault: "vault-test", ontologyFingerprint: "ontology-test", writesEnabled: true }),

    knowledge_lookup: ({ query }: Input) => {
      const hits = [...records.values()]
        .filter((rec) => rec.kind === "page" && !rec.withdrawn && rec.title === query)
        .map((rec) => ({ id: rec.id, title: rec.title, type: rec.type }));
      return { outcome: hits.length ? "found" : "none", hits };
    },

    knowledge_save_page: (input: Input) => {
      const requestId = need(input.requestId);
      const known = pageReceipts.get(requestId);
      if (known) return known;
      const rec = create("page", input, new Map());
      const receipt = { state: "published", id: rec.id, revision: rec.revision, hash: rec.hash };
      pageReceipts.set(requestId, receipt);
      return receipt;
    },

    knowledge_record: ({ id, includeEvidence }: Input) => {
      const rec = live(need(id));
      return {
        record: {
          id: rec.id,
          title: rec.title,
          type: rec.type,
          body: rec.body,
          fields: rec.fields,
          ...(rec.dependencies.length ? { dependencies: rec.dependencies } : {}),
          revision: rec.revision,
          hash: rec.hash,
        },
        ...(includeEvidence
          ? {
              evidence: rec.attachments.map((att) => ({
                path: att.path,
                sha256: att.sha256,
                excerpt: files.get(att.sha256),
              })),
            }
          : {}),
      };
    },

    knowledge_records: ({ kind, type, limit = 100, offset = 0 }: Input) => {
      const rows = [...records.values()].filter(
        (rec) => !rec.withdrawn && (!kind || rec.kind === kind) && (!type || rec.type === type),
      );
      const shown = rows.slice(offset, offset + limit).map((rec) => ({
        id: rec.id,
        kind: rec.kind,
        title: rec.title,
        type: rec.type,
        ...(rec.kind === "claim"
          ? {
              text: rec.body,
              claimKind: rec.claim?.claim_kind,
              date: rec.claim?.occurred_at,
              assertionOrigin: rec.claim?.assertion_origin,
              source: { id: rec.claim?.source_page },
            }
          : {}),
      }));
      return { records: shown, nextOffset: offset + limit < rows.length ? offset + limit : null };
    },

    knowledge_connections: ({ id, limit = 100, offset = 0 }: Input) => {
      const dependents = [...records.values()].filter(
        (rec) => !rec.withdrawn && rec.dependencies.includes(need(id)),
      );
      return {
        total: dependents.length,
        connections: dependents.slice(offset, offset + limit).map((rec) => ({ id: rec.id })),
      };
    },

    knowledge_attach: ({ data }: Input) => ({
      state: "complete",
      evidence: saveFile(Buffer.from(need(data), "base64").toString("utf8")),
    }),

    knowledge_attach_file: ({ filePath, sha256 }: Input) => {
      const text = readFileSync(path.resolve(workspace, need(filePath)), "utf8");
      if (sha(text) !== sha256) throw new Error("the file does not match its sha256");
      return { state: "complete", evidence: saveFile(text) };
    },

    knowledge_source_check: ({ key, sha256 }: Input) => {
      const source = sources.get(need(key));
      if (!source) return { state: "new" };
      return {
        state: source.sha256 === sha256 ? "unchanged" : "changed",
        receipt: { requestId: source.requestId, items: source.items },
      };
    },

    knowledge_publish_batch: ({ requestId, items, source, expectedPreviousRequestId }: Input) => {
      const known = batchReceipts.get(need(requestId));
      if (known) return known;
      const before = source ? sources.get(source.key) : undefined;
      if (source && before && before.sha256 !== source.sha256 && before.requestId !== expectedPreviousRequestId) {
        throw new Error("the batch does not name the earlier request of this source");
      }
      const refs = new Map<string, string>();
      const done: Rec[] = [];
      for (const item of need(items)) {
        const input = item.input;
        const rec = input.id
          ? Object.assign(checked(input), {
              title: input.title,
              body: input.body ?? "",
              dependencies: input.dependencies ?? [],
              revision: live(input.id).revision + 1,
            })
          : create(item.kind, input, refs);
        seal(rec);
        refs.set(item.key, rec.id);
        done.push(rec);
      }
      const receipt = { state: "published", requestId: need(requestId), items: done.map(receiptItem) };
      batchReceipts.set(receipt.requestId, receipt);
      if (source) {
        sources.set(source.key, { sha256: source.sha256, requestId: receipt.requestId, items: receipt.items });
      }
      return receipt;
    },

    knowledge_verify: ({ records: wanted }: Input) => {
      const list = need(wanted);
      const problems: { id: string; code: string }[] = [];
      for (const want of list) {
        const rec = records.get(want.id);
        const dependencies = rec?.dependencies ?? [];
        const code = !rec || rec.withdrawn
          ? "withdrawn"
          : want.expectedRevision !== undefined && want.expectedRevision !== rec.revision
            ? "revision"
            : want.expectedHash !== undefined && want.expectedHash !== rec.hash
              ? "hash"
              : dependencies.some((id) => !records.get(id) || records.get(id)?.withdrawn)
                ? "dependency-withdrawn"
                : want.expectedDependencies &&
                    want.expectedDependencies.toSorted().join() !== dependencies.toSorted().join()
                  ? "dependencies"
                  : undefined;
        if (code) problems.push({ id: want.id, code });
      }
      return { passed: list.length - problems.length, failed: problems.length, problems };
    },

    knowledge_withdraw: (input: Input) => {
      checked(input).withdrawn = true;
      return { state: "withdrawn", id: input.id };
    },

    knowledge_edit_body: (input: Input) => {
      const rec = checked(input);
      rec.body = rec.body.slice(0, input.start) + need(input.replacement) + rec.body.slice(input.end);
      rec.revision += 1;
      seal(rec);
      return { id: rec.id, revision: rec.revision, hash: rec.hash };
    },

    knowledge_evidence_read: ({ sha256, startLine = 1 }: Input) => {
      const text = files.get(need(sha256));
      if (text === undefined) throw new Error("no such evidence");
      const lines = text.split("\n");
      return {
        text: lines.slice(startLine - 1).join("\n"),
        range: { startLine, endLine: lines.length },
      };
    },
  };

  type Results = { [N in keyof typeof implementation]: ReturnType<(typeof implementation)[N]> };
  const tools: { [N in keyof Results]: (input: Input) => Results[N] } = implementation;

  return { tools, names: Object.keys(tools) };
}
