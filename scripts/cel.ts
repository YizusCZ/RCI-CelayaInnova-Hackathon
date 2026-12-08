import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { generateQrSvg, getLanIps, renderQrTerminal } from "./send-to-phone.ts";

const ROOT = resolve(import.meta.dirname, "..");
const MOBILE_PORT = Number(process.env.MOBILE_PORT ?? 8081);
const API_PORT = Number(process.env.PORT ?? 3000);
const QR_OUT_PATH =
  process.env.QR_OUT_PATH ??
  "/home/yizusrose/.gemini/antigravity/brain/2a71e118-f6a5-4e15-b0dc-b92ff2da27c8/qr-celular.svg";

function runAdb(args: string[]): { ok: boolean; out: string } {
  try {
    const out = execFileSync("adb", args, { encoding: "utf8", timeout: 6000 });
    return { ok: true, out: out.trim() };
  } catch (err) {
    return { ok: false, out: err instanceof Error ? err.message : String(err) };
  }
}

const pushedSerials = new Set<string>();

function checkAndPushAdb(logInitial = false): void {
  const devRes = runAdb(["devices", "-l"]);
  if (!devRes.ok) {
    if (logInitial) console.log("[cel] ADB no disponible:", devRes.out.split("\n")[0]);
    return;
  }
  if (logInitial) {
    console.log("[cel] Estado ADB:\n" + devRes.out);
  }
  const lines = devRes.out
    .split("\n")
    .slice(1)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("*"));

  const activeNow = new Set<string>();
  for (const line of lines) {
    const parts = line.split(/\s+/);
    const serial = parts[0];
    const state = parts[1];
    if (!serial) continue;
    if (state === "unauthorized" && logInitial) {
      console.log(`[cel] Teléfono detectado (${serial}) pero falta aceptar el aviso de Depuración USB en la pantalla del celular.`);
    }
    if (state === "device") {
      activeNow.add(serial);
      if (!pushedSerials.has(serial)) {
        const apkPath = resolve(ROOT, "apps/android/build/celaya-reporta.apk");
        const r1 = runAdb(["-s", serial, "reverse", `tcp:${MOBILE_PORT}`, `tcp:${MOBILE_PORT}`]);
        const r2 = runAdb(["-s", serial, "reverse", `tcp:${API_PORT}`, `tcp:${API_PORT}`]);
        let launched = false;
        if (existsSync(apkPath)) {
          const inst = runAdb(["-s", serial, "install", "-r", apkPath]);
          if (inst.ok) {
            const startApp = runAdb(["-s", serial, "shell", "am", "start", "-n", "mx.gob.celaya.reporta/.MainActivity"]);
            launched = startApp.ok;
            console.log(`[cel] APK nativo instalado y abierto en ${serial} (mx.gob.celaya.reporta)`);
          }
        }
        if (!launched) {
          const open = runAdb([
            "-s",
            serial,
            "shell",
            "am",
            "start",
            "-a",
            "android.intent.action.VIEW",
            "-d",
            `http://localhost:${MOBILE_PORT}`,
          ]);
          console.log(
            `[cel] PWA abierta en ${serial} -> http://localhost:${MOBILE_PORT} (reverse=${r1.ok && r2.ok}, abierto=${open.ok})`,
          );
        }
        pushedSerials.add(serial);
      }
    }
  }
  for (const prev of pushedSerials) {
    if (!activeNow.has(prev)) pushedSerials.delete(prev);
  }
}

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

const lanIps = getLanIps();
const primaryUrl = lanIps[0] ? `http://${lanIps[0]}:${MOBILE_PORT}` : `http://localhost:${MOBILE_PORT}`;

for (const svc of SERVICES) {
  const child = spawn(process.execPath, [svc.entry], {
    cwd: ROOT,
    env: { ...process.env, HOST: "0.0.0.0", PUBLIC_BASE_URL: primaryUrl },
  });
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

try {
  const svg = generateQrSvg(primaryUrl);
  writeFileSync(QR_OUT_PATH, svg, "utf8");
  console.log(`[cel] QR guardado en: ${QR_OUT_PATH}`);
} catch (err) {
  console.error("[cel] No se pudo escribir el QR SVG:", err);
}

console.log(`\n=============================================================`);
console.log(`  CELAYA REPORTA LISTO PARA TU CELULAR`);
console.log(`  App Web Wi-Fi:      ${primaryUrl}`);
if (lanIps[0]) {
  console.log(`  HTTPS Wi-Fi (GPS):  https://${lanIps[0]}:8443`);
  console.log(`  Descargar APK Wi-Fi:${primaryUrl}/celaya-reporta.apk`);
}
for (const ip of lanIps.slice(1)) {
  console.log(`  IP alternativa:     http://${ip}:${MOBILE_PORT}`);
}
console.log(`  USB (ADB reverse):  http://localhost:${MOBILE_PORT}`);
console.log(`  QR en navegador PC: http://localhost:${MOBILE_PORT}/qr.svg`);
console.log(`=============================================================\n`);
try {
  console.log(renderQrTerminal(primaryUrl) + "\n");
} catch {}

setTimeout(() => {
  checkAndPushAdb(true);
  setInterval(() => checkAndPushAdb(false), 4000).unref();
}, 900);
