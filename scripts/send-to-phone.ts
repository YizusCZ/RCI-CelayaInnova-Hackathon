import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";

const MOBILE_PORT = Number(process.env.MOBILE_PORT ?? 8081);
const API_PORT = Number(process.env.PORT ?? 3000);
const QR_OUT_PATH =
  process.env.QR_OUT_PATH ??
  "/home/yizusrose/.gemini/antigravity/brain/2a71e118-f6a5-4e15-b0dc-b92ff2da27c8/qr-celular.svg";

/**
 * ISO/IEC 18004 QR Code Version 3-L (29x29, up to 53 UTF-8 bytes) pure-TS SVG generator.
 */
export function buildQrMatrix(text: string): number[][] {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length > 53) throw new Error(`QR payload exceeds 53 bytes (${bytes.length})`);

  const N = 29;
  const DATA_CW = 55;
  const EC_CW = 15;

  // 1. Bit stream: Byte mode (0100) + 8-bit length + bytes + terminator + pad
  const bits: number[] = [0, 1, 0, 0];
  for (let i = 7; i >= 0; i--) bits.push((bytes.length >> i) & 1);
  for (const b of bytes) {
    for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1);
  }
  for (let i = 0; i < 4 && bits.length < DATA_CW * 8; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | (bits[i + j] ?? 0);
    data.push(v);
  }
  const pads = [0xec, 0x11];
  let padIdx = 0;
  while (data.length < DATA_CW) data.push(pads[padIdx++ % 2]!);

  // 2. Reed-Solomon GF(256) with 0x11d
  const exp = new Uint8Array(512);
  const log = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    exp[i] = x;
    log[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) exp[i] = exp[i - 255]!;
  const gfMul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : exp[log[a]! + log[b]!]!);

  let gen = [1];
  for (let i = 0; i < EC_CW; i++) {
    const next = new Array<number>(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j]!;
      next[j + 1] ^= gfMul(gen[j]!, exp[i]!);
    }
    gen = next;
  }

  const ec = new Array<number>(EC_CW).fill(0);
  for (const b of data) {
    const factor = b ^ ec[0]!;
    ec.shift();
    ec.push(0);
    for (let j = 0; j < EC_CW; j++) ec[j] ^= gfMul(gen[j + 1]!, factor);
  }

  const allBits: number[] = [];
  for (const cw of [...data, ...ec]) {
    for (let i = 7; i >= 0; i--) allBits.push((cw >> i) & 1);
  }
  for (let i = 0; i < 7; i++) allBits.push(0);

  // 3. Matrix & function patterns
  const grid: number[][] = Array.from({ length: N }, () => new Array<number>(N).fill(0));
  const reserved: boolean[][] = Array.from({ length: N }, () => new Array<boolean>(N).fill(false));
  const setFn = (r: number, c: number, val: number): void => {
    if (r >= 0 && r < N && c >= 0 && c < N) {
      grid[r]![c] = val;
      reserved[r]![c] = true;
    }
  };

  const drawFinder = (r0: number, c0: number): void => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFn(r0 + dr, c0 + dc, inOuter && (onBorder || inCore) ? 1 : 0);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, N - 7);
  drawFinder(N - 7, 0);

  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
      setFn(22 + dr, 22 + dc, dark ? 1 : 0);
    }
  }

  for (let i = 8; i < N - 8; i++) {
    setFn(6, i, i % 2 === 0 ? 1 : 0);
    setFn(i, 6, i % 2 === 0 ? 1 : 0);
  }

  setFn(N - 8, 8, 1);
  for (let i = 0; i < 9; i++) {
    if (!reserved[8]![i]) reserved[8]![i] = true;
    if (!reserved[i]![8]) reserved[i]![8] = true;
  }
  for (let i = 0; i < 8; i++) {
    reserved[8]![N - 1 - i] = true;
    reserved[N - 1 - i]![8] = true;
  }

  let bitIdx = 0;
  let upward = true;
  for (let right = N - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < N; step++) {
      const r = upward ? N - 1 - step : step;
      for (const c of [right, right - 1]) {
        if (!reserved[r]![c]) {
          const raw = allBits[bitIdx++] ?? 0;
          const masked = (r + c) % 2 === 0 ? raw ^ 1 : raw;
          grid[r]![c] = masked;
        }
      }
    }
    upward = !upward;
  }

  const data5 = 0b01000;
  let rem = data5 << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
  }
  const fmt = ((data5 << 10) | rem) ^ 0x5412;

  const tlCoords: Array<[number, number]> = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  for (let i = 0; i < 15; i++) {
    const bit = (fmt >> (14 - i)) & 1;
    const [r, c] = tlCoords[i]!;
    grid[r]![c] = bit;
  }
  for (let i = 0; i < 7; i++) grid[N - 1 - i]![8] = (fmt >> (14 - i)) & 1;
  for (let i = 7; i < 15; i++) grid[8]![N - 15 + i] = (fmt >> (14 - i)) & 1;

  return grid;
}

export function generateQrSvg(text: string): string {
  const grid = buildQrMatrix(text);
  const N = grid.length;
  const quiet = 4;
  const total = N + quiet * 2;
  const scale = 10;
  const size = total * scale;
  const rects: string[] = [];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      if (grid[r]![c]) {
        rects.push(`<rect x="${(c + quiet) * scale}" y="${(r + quiet) * scale}" width="${scale}" height="${scale}"/>`);
      }
    }
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size + 36}" width="${size}" height="${size + 36}">
  <rect width="100%" height="100%" rx="16" fill="#ffffff"/>
  <g fill="#111827">${rects.join("")}</g>
  <text x="${size / 2}" y="${size + 20}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="13" font-weight="700" fill="#911e3c">${text}</text>
</svg>`;
}

/** Renders an inverted-safe (white quiet zone, dark modules) terminal QR using Unicode half-blocks. */
export function renderQrTerminal(text: string): string {
  const grid = buildQrMatrix(text);
  const N = grid.length;
  const quiet = 2;
  const M = N + quiet * 2;
  const isDark = (r: number, c: number): boolean => {
    const gr = r - quiet;
    const gc = c - quiet;
    return gr >= 0 && gr < N && gc >= 0 && gc < N ? grid[gr]![gc] === 1 : false;
  };
  const lines: string[] = [];
  for (let r = 0; r < M; r += 2) {
    let line = "  \x1b[47;30m";
    for (let c = 0; c < M; c++) {
      const top = isDark(r, c);
      const bot = r + 1 < M ? isDark(r + 1, c) : false;
      line += top && bot ? "█" : top ? "▀" : bot ? "▄" : " ";
    }
    line += "\x1b[0m";
    lines.push(line);
  }
  return lines.join("\n");
}

export function getLanIps(): string[] {
  const nets = networkInterfaces();
  const ips: string[] = [];
  for (const [name, list] of Object.entries(nets)) {
    if (!list || /^(lo|docker|br-|veth|virbr|tun|tap)/.test(name)) continue;
    for (const info of list) {
      if (info.family === "IPv4" && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  return ips;
}

function runAdb(args: string[]): { ok: boolean; out: string } {
  try {
    const out = execFileSync("adb", args, { encoding: "utf8", timeout: 8000 });
    return { ok: true, out: out.trim() };
  } catch (err) {
    return { ok: false, out: err instanceof Error ? err.message : String(err) };
  }
}

async function waitForServer(url: string, timeoutMs = 6000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function main(): Promise<void> {
  const healthOk = await waitForServer(`http://127.0.0.1:${MOBILE_PORT}/health`);
  console.log(`SERVER_HEALTH: ${healthOk ? "READY" : "NOT_RESPONDING_YET"}`);

  const lanIps = getLanIps();
  const primaryUrl = lanIps[0] ? `http://${lanIps[0]}:${MOBILE_PORT}` : `http://localhost:${MOBILE_PORT}`;
  console.log("LAN_IPS:", JSON.stringify(lanIps));
  console.log("PRIMARY_PHONE_URL:", primaryUrl);

  const svg = generateQrSvg(primaryUrl);
  writeFileSync(QR_OUT_PATH, svg, "utf8");
  console.log("QR_SVG_SAVED:", QR_OUT_PATH);

  const devRes = runAdb(["devices", "-l"]);
  console.log("ADB_DEVICES:\n" + devRes.out);

  if (devRes.ok) {
    const connected = devRes.out
      .split("\n")
      .slice(1)
      .map((l) => l.trim())
      .filter((l) => l && /\bdevice\b/.test(l) && !l.startsWith("*"));

    if (connected.length > 0) {
      for (const line of connected) {
        const serial = line.split(/\s+/)[0]!;
        const r1 = runAdb(["-s", serial, "reverse", `tcp:${MOBILE_PORT}`, `tcp:${MOBILE_PORT}`]);
        const r2 = runAdb(["-s", serial, "reverse", `tcp:${API_PORT}`, `tcp:${API_PORT}`]);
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
          `ADB_PUSHED_${serial}:`,
          JSON.stringify({ reverseMobile: r1.ok, reverseApi: r2.ok, openedOnPhone: open.ok, detail: open.out }),
        );
      }
    } else {
      console.log("ADB_STATUS: NO_USB_DEVICE_ATTACHED");
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
