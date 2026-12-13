import {
  ANIMAL_MUERTO_PETICION_PREFIX,
  MAX_PETICION_LENGTH,
  SIAC_TEST_PROBE_PREFIX,
} from "@celaya/contracts";

/**
 * Normalizes arbitrary Unicode text to 100% printable ASCII / Latin-1 safe characters (H17):
 * maps `·`, `•`, `–`, `—` to `-`, smart quotes to `' / "`, strips accents, emojis, and control chars.
 */
export function toAsciiSafe(value: string): string {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[·•–—―]/g, "-")
    .replace(/[‘’‚´`]/g, "'")
    .replace(/[“”„«»]/g, '"')
    .replace(/…/g, "...")
    .replace(/[\u00a0\t\r]+/g, " ")
    .replace(/[^\x20-\x7e\n]/g, "")
    .replace(/ {2,}/g, " ")
    .trim();
}

export interface PeticionInput {
  categoria: string;
  subtipo: string;
  severidad: number;
  urgencia: string;
  pCalibrated: number;
  resumen: string;
  lat: number;
  lng: number;
  evidenceUrl: string | null;
  ref: string;
  apoyos: number;
  testPrefix?: boolean;
  testProbe?: boolean;
  isAnimalMuerto?: boolean;
}

export interface FormatPeticionOptions {
  categoria?: string | undefined;
  subtipo?: string | undefined;
  severidad?: number | undefined;
  urgencia?: string | undefined;
  pCalibrated?: number | undefined;
  confianza?: number | undefined;
  resumen?: string | undefined;
  resumenTecnico?: string | undefined;
  descripcion?: string | undefined;
  text?: string | undefined;
  lat?: number | undefined;
  lng?: number | undefined;
  evidenceUrl?: string | null | undefined;
  ref?: string | undefined;
  clientId?: string | undefined;
  apoyos?: number | undefined;
  testProbe?: boolean | undefined;
  testPrefix?: boolean | undefined;
  isAnimalMuerto?: boolean | undefined;
}

export interface FormatPeticionFlags {
  testProbe?: boolean | undefined;
  testPrefix?: boolean | undefined;
  isAnimalMuerto?: boolean | undefined;
  lat?: number | undefined;
  lng?: number | undefined;
  evidenceUrl?: string | null | undefined;
  ref?: string | undefined;
  apoyos?: number | undefined;
}

/**
 * Formats an ASCII-safe `peticion` string (`<= 480` chars, `|` and `-` separators, zero emojis/middle-dots/control chars):
 * - Prepends `PRUEBA TECNICA - NO ATENDER` when `testProbe` (or `testPrefix`) is true.
 * - Prepends `[ANIMAL MUERTO]` when `isAnimalMuerto` is true (or `subtipo === "ANIMAL_EN_VIA"` / `categoria === "ANIMAL_MUERTO"`).
 * - Preserves GPS coordinates, evidence link, and reference tail when truncating long descriptions (§5.3).
 */
export function formatPeticionAscii(
  inputOrText: FormatPeticionOptions | PeticionInput | string,
  flags: FormatPeticionFlags = {},
): string {
  const opts: FormatPeticionOptions =
    typeof inputOrText === "string"
      ? { text: inputOrText, ...flags }
      : { ...flags, ...inputOrText };

  const isTestProbe = Boolean(opts.testProbe ?? opts.testPrefix);
  const isAnimal =
    Boolean(opts.isAnimalMuerto) ||
    opts.subtipo === "ANIMAL_EN_VIA" ||
    opts.categoria === "ANIMAL_MUERTO";

  const prefixes: string[] = [];
  if (isTestProbe) prefixes.push(`${SIAC_TEST_PROBE_PREFIX} |`);
  if (isAnimal) prefixes.push(ANIMAL_MUERTO_PETICION_PREFIX);
  const prefixStr = prefixes.length > 0 ? `${prefixes.join(" ")} ` : "";

  const bodySource =
    opts.resumen ?? opts.resumenTecnico ?? opts.descripcion ?? opts.text ?? "";

  // Structured [IA] multi-line format when classification metadata is provided
  if (opts.categoria && opts.subtipo) {
    const sev = opts.severidad ?? 3;
    const urg = opts.urgencia ?? "MEDIA";
    const p = opts.pCalibrated ?? opts.confianza ?? 0.9;
    const header = toAsciiSafe(
      `${prefixStr}[IA] ${opts.categoria}/${opts.subtipo} | SEV ${sev}/5 | URG ${urg} | p=${p.toFixed(2)}`,
    );

    const tailLines: string[] = [];
    if (typeof opts.lat === "number" && typeof opts.lng === "number") {
      tailLines.push(
        `GPS ${opts.lat.toFixed(5)},${opts.lng.toFixed(5)}${opts.evidenceUrl ? ` | Evidencia: ${opts.evidenceUrl}` : ""}`,
      );
    } else if (opts.evidenceUrl) {
      tailLines.push(`Evidencia: ${opts.evidenceUrl}`);
    }
    const refToken = opts.ref ?? (opts.clientId ? opts.clientId.slice(0, 8) : undefined);
    if (refToken !== undefined || opts.apoyos !== undefined) {
      const parts: string[] = [];
      if (refToken) parts.push(`Ref: ${refToken}`);
      parts.push(`Apoyos: ${opts.apoyos ?? 1}`);
      tailLines.push(parts.join(" | "));
    }

    const tail = toAsciiSafe(tailLines.join("\n"));
    let body = toAsciiSafe(bodySource).replace(/\n+/g, " ").trim();

    if (tail.length > 0) {
      const budget = MAX_PETICION_LENGTH - header.length - tail.length - 2;
      if (budget <= 0) {
        body = "";
      } else if (body.length > budget) {
        body = budget > 3 ? `${body.slice(0, budget - 3).trimEnd()}...` : body.slice(0, budget);
      }
      const combined = [header, body, tail].filter((s) => s.length > 0).join("\n");
      return combined.length > MAX_PETICION_LENGTH
        ? combined.slice(0, MAX_PETICION_LENGTH).trimEnd()
        : combined;
    }

    const budget = MAX_PETICION_LENGTH - header.length - 1;
    if (budget <= 0) return header.slice(0, MAX_PETICION_LENGTH);
    if (body.length > budget) {
      body = budget > 3 ? `${body.slice(0, budget - 3).trimEnd()}...` : body.slice(0, budget);
    }
    return body ? `${header}\n${body}` : header;
  }

  // Plain-text / custom description mode with prefixes + optional GPS/evidence tail
  const cleanPrefix = toAsciiSafe(prefixStr);
  const tailParts: string[] = [];
  if (typeof opts.lat === "number" && typeof opts.lng === "number") {
    tailParts.push(`GPS ${opts.lat.toFixed(5)},${opts.lng.toFixed(5)}`);
  }
  if (opts.evidenceUrl) {
    tailParts.push(`Evidencia: ${opts.evidenceUrl}`);
  }
  if (opts.ref) {
    tailParts.push(`Ref: ${opts.ref}`);
  }
  if (opts.apoyos !== undefined) {
    tailParts.push(`Apoyos: ${opts.apoyos}`);
  }
  const tail = toAsciiSafe(tailParts.join(" | "));
  let body = toAsciiSafe(bodySource).replace(/\n+/g, " ").trim();

  const prefixJoin = cleanPrefix ? `${cleanPrefix} ` : "";
  const tailJoin = tail ? ` | ${tail}` : "";
  const budget = MAX_PETICION_LENGTH - prefixJoin.length - tailJoin.length;

  if (budget <= 0) {
    const fallback = `${prefixJoin}${body}`.trim();
    return fallback.slice(0, MAX_PETICION_LENGTH).trimEnd();
  }
  if (body.length > budget) {
    body = budget > 3 ? `${body.slice(0, budget - 3).trimEnd()}...` : body.slice(0, budget);
  }
  const result = `${prefixJoin}${body}${tailJoin}`.trim();
  return result.length > MAX_PETICION_LENGTH
    ? result.slice(0, MAX_PETICION_LENGTH).trimEnd()
    : result;
}

/** Backwards-compatible alias for structured `[IA]` `peticion` generation (§5.3). */
export function buildPeticion(input: PeticionInput): string {
  return formatPeticionAscii(input);
}
