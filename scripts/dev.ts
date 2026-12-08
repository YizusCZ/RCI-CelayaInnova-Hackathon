import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SERVICES = [
  { name: "api", color: "\x1b[36m", entry: "apps/api/src/server.ts" },
  { name: "mobile", color: "\x1b[35m", entry: "apps/mobile/server.ts" },
] as const;

const children: ChildProcess[] = [];
let shuttingDown = false;

function shutdown(code = 0): void {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) child.kill("SIGTERM");
  }
  setTimeout(() => process.exit(code), 150).unref();
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

for (const svc of SERVICES) {
  const child = spawn(process.execPath, [svc.entry], { cwd: ROOT, env: process.env });
  children.push(child);
  for (const [stream, out] of [
    [child.stdout, process.stdout],
    [child.stderr, process.stderr],
  ] as const) {
    createInterface({ input: stream }).on("line", (line) => {
      out.write(`${svc.color}[${svc.name}]\x1b[0m ${line}\n`);
    });
  }
  child.on("exit", (code) => {
    if (!shuttingDown && code && code !== 0) shutdown(code);
  });
}
