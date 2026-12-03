import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parseSync } from "oxc-parser";

const SOURCE = /\.(c|m)?tsx?$/;
const SKIPPED = new Set(["node_modules", "dist"]);
const LINK = /github\.com\/[\w.-]+\/[\w.-]+\/(issues|pull)\/\d+|rfc-editor\.org\/|\bRFC \d+\b/;
const LEGAL = /copyright|SPDX-License-Identifier/i;

type Comment = { type: "Line" | "Block"; value: string; start: number; end: number };

function sources(path: string): string[] {
  if (statSync(path).isFile()) return SOURCE.test(path) ? [path] : [];
  return readdirSync(path)
    .filter((name) => !SKIPPED.has(name))
    .flatMap((name) => sources(join(path, name)));
}

function kept(comment: Comment, source: string) {
  const text = comment.value.trim();
  if (text.startsWith("prettier-ignore")) return true;
  if (LINK.test(text)) return true;
  if (text.startsWith("External constraint:")) return true;
  const isBlock = comment.type === "Block";
  if (isBlock && LEGAL.test(text) && source.slice(0, comment.start).trim() === "") return true;
  return isBlock && comment.value.startsWith("*") && /^\s*export\s/.test(source.slice(comment.end));
}

const paths = process.argv.slice(2);
if (paths.length === 0) {
  console.error("usage: bun scripts/no-comments.ts <file-or-dir>...");
  process.exit(2);
}
let count = 0;
for (const file of paths.flatMap(sources)) {
  const source = readFileSync(file, "utf8");
  for (const comment of parseSync(file, source).comments) {
    if (kept(comment, source)) continue;
    count += 1;
    const line = source.slice(0, comment.start).split("\n").length;
    console.error(
      `${relative(process.cwd(), file)}:${line}: ${source.slice(comment.start, comment.end).split("\n")[0]}\n  fix: delete it; if it guards a constraint, make that a type, runtime check, test or lint`,
    );
  }
}
if (count > 0) {
  console.error(
    `\n${count} comment(s) not on the keep list: legal headers, prettier-ignore, public API doc comments on exports, issue or RFC links, and "External constraint:" notes.`,
  );
  process.exit(1);
}
console.log(`no-comments: ${paths.join(" ")} clean`);
