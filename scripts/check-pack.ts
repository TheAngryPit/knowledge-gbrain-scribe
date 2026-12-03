import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  return Object.values(record(value)).flatMap(strings);
}

function json(path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  return record(parsed);
}

const work = mkdtempSync(join(tmpdir(), "gbrain-scribe-pack-"));
const failures: string[] = [];
try {
  execFileSync("bun", ["pm", "pack", "--destination", work, "--quiet"], { stdio: "inherit" });
  const tarball = readdirSync(work).find((name) => name.endsWith(".tgz"));
  if (!tarball) throw new Error("bun pm pack wrote no .tgz");
  execFileSync("tar", ["xzf", join(work, tarball), "-C", work]);
  const root = join(work, "package");

  const manifest = json(join(root, "openclaw.plugin.json"));
  const openclaw = record(json(join(root, "package.json")).openclaw);
  const referenced = [
    ...strings(openclaw.extensions),
    ...strings(openclaw.controlUi),
    ...strings(manifest.skills),
    ...strings(record(manifest.controlUi)),
  ];
  for (const path of referenced) {
    if (!existsSync(join(root, path))) failures.push(`${path} is referenced but not in the tarball: add it to package.json "files"`);
  }
  for (const dir of strings(manifest.skills)) {
    const skillsRoot = join(root, dir);
    if (!existsSync(skillsRoot)) continue;
    for (const name of readdirSync(skillsRoot)) {
      if (statSync(join(skillsRoot, name)).isDirectory() && !existsSync(join(skillsRoot, name, "SKILL.md"))) {
        failures.push(`${dir}/${name} has no SKILL.md in the tarball`);
      }
    }
  }
  for (const entry of strings(openclaw.extensions).filter((path) => existsSync(join(root, path)))) {
    const loaded: unknown = await import(pathToFileURL(join(root, entry)).href);
    const id = record(record(loaded).default).id;
    if (id !== manifest.id) failures.push(`${entry} default export id is ${String(id)}, manifest id is ${String(manifest.id)}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`check-pack: ${failure}`);
  process.exit(1);
}
console.log("check-pack: tarball has every referenced file and its entry loads");
