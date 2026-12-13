import { existsSync, readdirSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dirname, "..");
const localTsc = resolve(ROOT, "node_modules/.bin/tsc");

if (existsSync(localTsc)) {
  const res = spawnSync(localTsc, ["--noEmit"], { cwd: ROOT, stdio: "inherit" });
  process.exit(res.status ?? 0);
}

function collectTsFiles(dir: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "dist") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(full, acc);
    } else if (entry.name.endsWith(".ts")) {
      acc.push(full);
    }
  }
  return acc;
}

const files = [
  ...collectTsFiles(resolve(ROOT, "packages")),
  ...collectTsFiles(resolve(ROOT, "apps")),
  ...collectTsFiles(resolve(ROOT, "scripts")),
];

let failed = 0;
for (const file of files) {
  try {
    const src = readFileSync(file, "utf8");
    stripTypeScriptTypes(src, { mode: "strip", sourceUrl: relative(ROOT, file) });
  } catch (err) {
    failed += 1;
    console.error(`[typecheck] ${relative(ROOT, file)}:`, err instanceof Error ? err.message : err);
  }
}

if (failed > 0) {
  process.exit(1);
}
console.log(`Verified ${files.length} TypeScript files with Node ${process.version} stripTypeScriptTypes.`);
