import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Local persistence on `node:sqlite` (zero dependencies). The schema mirrors the Postgres design in
 * PLAN §5.7 (minus PostGIS): every FSM transition is a single-statement Compare-And-Swap
 * `UPDATE ... WHERE estado IN (...) RETURNING *`, so concurrent commit / hold / sweeper calls are safe.
 * Citizen contact data (only when the citizen opts in) is kept AES-256-GCM encrypted in
 * `reports.contact_enc` until the SIAC call, then erased; it expires after 30 minutes either way.
 */
const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS installs (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  expo_push_token TEXT,
  locale TEXT NOT NULL DEFAULT 'es-MX',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE,
  install_id TEXT NOT NULL,
  estado TEXT NOT NULL,
  routing_status TEXT NOT NULL,
  input_mode TEXT NOT NULL,
  categoria TEXT NOT NULL,
  subtipo TEXT NOT NULL,
  anillo TEXT,
  clave_area INTEGER,
  clave_servicio INTEGER CHECK (clave_servicio IS NULL OR clave_servicio NOT IN (37, 39, 40, 59, 80)),
  servicio TEXT,
  dependencia TEXT,
  sla_dias INTEGER,
  clave_colonia INTEGER NOT NULL CHECK (clave_colonia <> 1),
  colonia TEXT NOT NULL,
  calle TEXT NOT NULL,
  numero TEXT NOT NULL,
  entrecalle1 TEXT NOT NULL DEFAULT '',
  entrecalle2 TEXT NOT NULL DEFAULT '',
  colonia_fuente TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  location_source TEXT NOT NULL,
  outside_municipality INTEGER NOT NULL DEFAULT 0,
  titulo TEXT NOT NULL,
  resumen TEXT NOT NULL,
  severidad INTEGER NOT NULL,
  urgencia TEXT NOT NULL,
  p_calibrated REAL NOT NULL,
  classification_json TEXT NOT NULL,
  ai_json TEXT NOT NULL,
  routing_json TEXT NOT NULL,
  evidence_token TEXT,
  folio INTEGER UNIQUE,
  apoyos INTEGER NOT NULL DEFAULT 1,
  commit_after TEXT,
  commit_attempts INTEGER NOT NULL DEFAULT 0,
  modo_prueba INTEGER NOT NULL DEFAULT 0,
  accessibility_no_timer INTEGER NOT NULL DEFAULT 0,
  estado_siac_codigo INTEGER,
  last_polled_at TEXT,
  captured_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reports_install ON reports (install_id, created_at);
CREATE INDEX IF NOT EXISTS reports_estado ON reports (estado, commit_after);
CREATE INDEX IF NOT EXISTS reports_geo ON reports (categoria, lat, lng);

CREATE TABLE IF NOT EXISTS client_requests (
  client_id TEXT PRIMARY KEY,
  report_id TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS report_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id TEXT NOT NULL REFERENCES reports(id),
  paso TEXT NOT NULL,
  fuente TEXT NOT NULL,
  detalle TEXT,
  at TEXT NOT NULL,
  dedupe_key TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS report_events_report ON report_events (report_id, id);

CREATE TABLE IF NOT EXISTS supporters (
  report_id TEXT NOT NULL REFERENCES reports(id),
  install_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (report_id, install_id)
);

CREATE TABLE IF NOT EXISTS corrections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id TEXT NOT NULL REFERENCES reports(id),
  from_subtipo TEXT NOT NULL,
  to_subtipo TEXT NOT NULL,
  notas TEXT,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS evidence (
  token TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  bytes BLOB NOT NULL,
  created_at TEXT NOT NULL
);

-- Content-addressed evidence repository (services/media.ts): one row per distinct photo.
CREATE TABLE IF NOT EXISTS media (
  sha256 TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  bytes BLOB,
  created_at TEXT NOT NULL
);

-- Sliding-window rate limits shared by every instance (merged through the cloud snapshot).
CREATE TABLE IF NOT EXISTS rate_hits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_hits_key ON rate_hits (key, at);

CREATE TABLE IF NOT EXISTS evidence_media (
  token TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL REFERENCES media(sha256)
);
`;

export interface ReportRow {
  id: string;
  client_id: string;
  install_id: string;
  estado: string;
  routing_status: string;
  input_mode: string;
  categoria: string;
  subtipo: string;
  anillo: string | null;
  clave_area: number | null;
  clave_servicio: number | null;
  servicio: string | null;
  dependencia: string | null;
  sla_dias: number | null;
  clave_colonia: number;
  colonia: string;
  calle: string;
  numero: string;
  entrecalle1: string;
  entrecalle2: string;
  colonia_fuente: string;
  lat: number;
  lng: number;
  location_source: string;
  outside_municipality: number;
  titulo: string;
  resumen: string;
  severidad: number;
  urgencia: string;
  p_calibrated: number;
  classification_json: string;
  ai_json: string;
  routing_json: string;
  evidence_token: string | null;
  folio: number | null;
  apoyos: number;
  commit_after: string | null;
  commit_attempts: number;
  modo_prueba: number;
  accessibility_no_timer: number;
  estado_siac_codigo: number | null;
  last_polled_at: string | null;
  contact_enc: string | null;
  captured_at: string;
  created_at: string;
  updated_at: string;
}

export interface EventRow {
  id: number;
  report_id: string;
  paso: string;
  fuente: string;
  detalle: string | null;
  at: string;
}

export function openDatabase(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  // Additive migrations for databases created by older versions (snapshots restored from Blob).
  const cols = new Set((db.prepare("PRAGMA table_info(reports)").all() as Array<{ name: string }>).map((c) => c.name));
  if (!cols.has("contact_enc")) db.exec("ALTER TABLE reports ADD COLUMN contact_enc TEXT");
  return db;
}

export type Db = DatabaseSync;
