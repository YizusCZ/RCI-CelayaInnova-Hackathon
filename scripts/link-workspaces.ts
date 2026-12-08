import { existsSync, lstatSync, mkdirSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SCOPE_DIR = resolve(ROOT, "node_modules/@celaya");

const WORKSPACE_LINKS: ReadonlyArray<readonly [name: string, relTarget: string]> = [
  ["contracts", "../../packages/contracts"],
  ["siac-gateway", "../../packages/siac-gateway"],
  ["geo", "../../packages/geo"],
  ["ai", "../../packages/ai"],
  ["voz", "../../packages/voz"],
  ["api", "../../apps/api"],
  ["mobile", "../../apps/mobile"],
];

mkdirSync(SCOPE_DIR, { recursive: true });

for (const [name, relTarget] of WORKSPACE_LINKS) {
  const linkPath = resolve(SCOPE_DIR, name);
  const absTarget = resolve(dirname(linkPath), relTarget);
  if (!existsSync(absTarget)) {
    throw new Error(`Workspace target missing for @celaya/${name}: ${absTarget}`);
  }
  try {
    const stat = lstatSync(linkPath);
    if (stat.isSymbolicLink() || stat.isFile() || stat.isDirectory()) {
      unlinkSync(linkPath);
    }
  } catch {
    // link does not exist yet
  }
  symlinkSync(relTarget, linkPath, "dir");
  console.log(`Linked @celaya/${name} -> ${relTarget}`);
}
