// Celaya Reporta — PWA client (no build step). Talks to the BFF through the same origin
// (apps/mobile/server.ts proxies /v1, /e and /health), so it also works from a phone on the LAN.
import { readExifGps } from "./exif.js";

const DEMO_LOCATION = { lat: 20.52281, lng: -100.81427 }; // Zona Centro (PLAN §5.5)
const $ = (id) => document.getElementById(id);
const store = {
  get: (k, d = null) => {
    try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; }
  },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
};
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString("es-MX", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Mexico_City" }) : "");
const uuid = () => crypto.randomUUID?.() ?? "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));
const announce = (el) => setTimeout(() => el?.focus(), 30);

const state = {
  photoB64: null,
  photoGps: null,
  audio: null, // { b64, mime }
  recorder: null,
  device: null, // { lat, lng, accuracyM }
  current: null, // last ReportCreateResponse
  timer: null,
  categorias: null,
  detailTimer: null,
  items: [],
  forceNext: false,
};

// ------------------------------------------------------------------ API -------------------
async function token() {
  let t = store.get("installToken");
  if (t) return t;
  const r = await fetch("/v1/installs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ platform: "web" }) });
  if (!r.ok) throw new Error("No se pudo registrar el dispositivo");
  t = (await r.json()).installToken;
  store.set("installToken", t);
  return t;
}

async function api(path, { method = "GET", body } = {}) {
  const headers = { "x-install-token": await token() };
  const form = body instanceof FormData;
  if (body !== undefined && !form) headers["content-type"] = "application/json";
  const r = await fetch(path, { method, headers, body: body === undefined ? undefined : form ? body : JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) store.set("installToken", null);
  if (!r.ok) throw Object.assign(new Error(data.mensaje || data.message || `Error ${r.status}`), { status: r.status, data });
  return data;
}

// Photos/audio travel as binary multipart (≈25 % fewer bytes than base64 JSON: less mobile data).
// The outbox keeps the base64 copy in localStorage and converts it right before sending.
function b64ToBlob(b64, mime) {
  const bin = atob(String(b64).replace(/^data:[^;]+;base64,/, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return new Blob([out], { type: mime });
}
function reportForm(payload) {
  const f = new FormData();
  f.set("meta", JSON.stringify(payload.meta));
  if (payload.photoBase64) f.set("photo", b64ToBlob(payload.photoBase64, "image/jpeg"), "foto.jpg");
  if (payload.audioBase64) f.set("audio", b64ToBlob(payload.audioBase64, payload.audioMime || "audio/webm"), "voz");
  return f;
}

// ------------------------------------------------------------------ Navigation -------------
const VIEWS = ["home", "report", "result", "list", "detail", "help", "me"];
const TAB_OF = { home: "home", report: "report", result: "report", list: "list", detail: "list", help: "help", me: "me" };
function show(view) {
  for (const v of VIEWS) {
    const el = $(`view-${v}`);
    el.hidden = v !== view;
    if (v === view) { el.classList.remove("enter"); void el.offsetWidth; el.classList.add("enter"); }
  }
  for (const t of document.querySelectorAll(".tab")) {
    const active = t.dataset.tab === TAB_OF[view];
    t.classList.toggle("active", active);
    if (active) t.setAttribute("aria-current", "page"); else t.removeAttribute("aria-current");
  }
  document.body.classList.toggle("immersive", view === "detail");
  if (view !== "detail") clearInterval(state.detailTimer);
  window.scrollTo(0, 0);
}
function go(tab) {
  show(tab);
  if (tab === "list") renderList();
  if (tab === "home") renderHome();
}
document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => go(t.dataset.tab)));
document.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => go(b.dataset.go)));

// ------------------------------------------------------------------ Visual helpers ---------
const icon = (name, cls = "") => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const CAT_ICON = { LUMINARIA: "lamp", BACHE: "alert", ARBOL: "tree", BASURA_ESCOMBRO: "trash", RECOLECCION: "trash", ANIMAL_MUERTO: "paw", FAUNA_RIESGO: "alert", ESPACIO_PUBLICO: "leaf", TRANSPORTE_PUBLICO: "bus" };
const catIcon = (c) => CAT_ICON[c] ?? "pin";
// The API builds evidence URLs with its own public base; keep only the path so the phone uses this origin's proxy.
const photoUrl = (evidenceUrl) => { try { return evidenceUrl ? `${new URL(evidenceUrl, location.href).pathname}/foto` : null; } catch { return null; } };
const fmtShort = (iso) => (iso ? new Date(iso).toLocaleDateString("es-MX", { day: "numeric", month: "short", timeZone: "America/Mexico_City" }) : "");
// SIAC stores names in capitals ("ZONA CENTRO", "PARQUES Y JARDINES"): show them in sentence-friendly title case.
const SMALL = new Set(["de", "del", "la", "las", "el", "los", "y", "en", "a", "al", "por", "con"]);
const nice = (s) => {
  const t = String(s ?? "").trim();
  if (!t || t !== t.toUpperCase() || !/[A-ZÁÉÍÓÚÑ]/.test(t)) return t;
  return t.toLowerCase().replace(/[\p{L}\d][\p{L}\d.]*/gu, (w, i) => (i > 0 && SMALL.has(w) ? w : w[0].toUpperCase() + w.slice(1)));
};
const fmtDay = (ymd) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd ?? ""); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)).toLocaleDateString("es-MX", { day: "numeric", month: "long", timeZone: "UTC" }) : (ymd ?? ""); };
function thumbHtml(item, cls = "thumb") {
  const src = photoUrl(item.evidenceUrl);
  const fallback = icon(catIcon(item.categoria));
  return `<span class="${cls}" data-fallback="${esc(catIcon(item.categoria))}">${src ? `<img src="${esc(src)}" alt="" loading="lazy">` : fallback}</span>`;
}
// Replace broken evidence photos (report sent without photo) by the category icon.
document.addEventListener("error", (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement)) return;
  const box = img.closest("[data-fallback]");
  if (box) img.outerHTML = icon(box.dataset.fallback);
}, true);

// ------------------------------------------------------------------ Location --------------
function locationForReport() {
  if ($("opt-jury").checked) return { ...DEMO_LOCATION, source: "DEMO_FALLBACK" };
  if (state.photoGps) return { ...state.photoGps, source: "PHOTO_EXIF" };
  if (state.device) return { ...state.device, source: "DEVICE_GPS" };
  return { ...DEMO_LOCATION, source: "DEMO_FALLBACK" };
}
function renderLoc() {
  const l = locationForReport();
  const label = { DEVICE_GPS: "Ubicación del GPS de tu teléfono", PHOTO_EXIF: "Ubicación guardada en la foto", DEMO_FALLBACK: "Ubicación de prueba en Zona Centro" }[l.source];
  $("loc").textContent = `${label} · ${l.lat.toFixed(5)}, ${l.lng.toFixed(5)}`;
}
function locate() {
  if (!("geolocation" in navigator) || !window.isSecureContext) {
    $("loc").textContent = "Este navegador no permite usar el GPS aquí (requiere HTTPS). Usaremos la ubicación de la foto o la de prueba.";
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (p) => { state.device = { lat: p.coords.latitude, lng: p.coords.longitude, accuracyM: Math.round(p.coords.accuracy) }; renderLoc(); },
    () => { renderLoc(); },
    { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 },
  );
}

// ------------------------------------------------------------------ Capture ---------------
async function onPhoto(file) {
  if (!file) return;
  const buf = await file.arrayBuffer();
  state.photoGps = readExifGps(buf); // BEFORE re-encoding (PLAN §5.1)
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => null);
  if (!bitmap) { alert("No pudimos leer la imagen."); return; }
  const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.72); // re-encode → EXIF removed
  state.photoB64 = dataUrl.split(",")[1];
  const img = document.createElement("img");
  img.src = dataUrl;
  img.alt = "Vista previa de la foto (sin metadatos)";
  $("preview-media").replaceChildren(img);
  $("preview-caption").textContent = `${canvas.width}×${canvas.height} px · ${Math.round((state.photoB64.length * 3) / 4 / 1024)} KB · metadatos eliminados${state.photoGps ? " · ubicación tomada de la foto" : ""}`;
  $("preview").hidden = false;
  $("drop").hidden = true;
  renderLoc();
  updateSend();
}
$("photo-camera").addEventListener("change", (e) => onPhoto(e.target.files[0]));
$("photo-gallery").addEventListener("change", (e) => onPhoto(e.target.files[0]));
$("preview-clear").addEventListener("click", () => {
  state.photoB64 = null; state.photoGps = null; $("preview").hidden = true; $("drop").hidden = false; $("preview-media").replaceChildren();
  $("photo-camera").value = ""; $("photo-gallery").value = ""; renderLoc(); updateSend();
});
$("text").addEventListener("input", updateSend);
$("opt-jury").addEventListener("change", renderLoc);
function renderAnon() {
  const anon = $("opt-anon").checked;
  $("contact").hidden = anon;
  const name = $("c-name").value.trim();
  $("anon-text").textContent = anon ? "Reportarás de forma anónima." : name ? `Reportarás como ${name}.` : "Reportarás con tus datos de contacto.";
  const initials = !anon && name ? name.split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase() : "TÚ";
  $("avatar").textContent = initials;
  $("me-dot").textContent = initials;
}
$("opt-anon").addEventListener("change", renderAnon);
$("c-name").addEventListener("input", renderAnon);

$("voice-btn").addEventListener("click", async () => {
  if (state.recorder) { state.recorder.stop(); return; }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    $("voice-status").textContent = "Este navegador no permite grabar audio aquí (requiere HTTPS). Escribe la descripción.";
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const rec = new MediaRecorder(stream);
    const chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      clearTimeout(rec._limit);
      state.recorder = null;
      $("voice-btn").setAttribute("aria-pressed", "false");
      $("voice-label").textContent = "Grabar otra";
      const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
      const b64 = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(",")[1]); fr.readAsDataURL(blob); });
      state.audio = { b64, mime: blob.type };
      $("voice-status").textContent = `Nota de voz lista (${Math.round(blob.size / 1024)} KB).`;
      updateSend();
    };
    rec.start();
    rec._limit = setTimeout(() => rec.state === "recording" && rec.stop(), 15000);
    state.recorder = rec;
    $("voice-btn").setAttribute("aria-pressed", "true");
    $("voice-label").textContent = "Detener (máx. 15 s)";
    $("voice-status").textContent = "Grabando…";
  } catch {
    $("voice-status").textContent = "No se pudo acceder al micrófono.";
  }
});

function inputMode() {
  const text = $("text").value.trim();
  if (state.photoB64 && text) return "PHOTO_AND_TEXT";
  if (state.photoB64) return "PHOTO_ONLY";
  if (state.audio) return "AUDIO_ONLY";
  return "TEXT_ONLY";
}
function updateSend() {
  const ok = !!state.photoB64 || !!state.audio || $("text").value.trim().length >= 3;
  $("send").disabled = !ok;
  $("send-hint").hidden = ok;
}

// ------------------------------------------------------------------ Outbox (offline) ------
function outbox() { return store.get("outbox", []); }
function saveOutbox(items) { store.set("outbox", items); renderNet(); }
function renderNet() {
  const n = outbox().length;
  $("net").textContent = !navigator.onLine ? "Sin conexión" : n ? `${n} por enviar` : "";
  $("outbox-status").textContent = n ? `${n === 1 ? "1 reporte espera" : `${n} reportes esperan`} señal: se enviarán solos, no necesitas hacer nada.` : "";
  $("outbox-status").hidden = !n;
}
async function flushOutbox() {
  if (!navigator.onLine) return;
  for (const item of outbox()) {
    try {
      const res = await api("/v1/reports", { method: "POST", body: reportForm(item) });
      saveOutbox(outbox().filter((x) => x.meta.clientId !== item.meta.clientId));
      // Queued reports were confirmed by the citizen when they were captured: commit right away.
      if (res.estado === "PENDING_COMMIT") await api(`/v1/reports/${res.reportId}/commit`, { method: "POST" }).catch(() => {});
    } catch (e) {
      if (e.status && e.status < 500 && e.status !== 429) saveOutbox(outbox().filter((x) => x.meta.clientId !== item.meta.clientId));
      break;
    }
  }
}
window.addEventListener("online", () => { renderNet(); flushOutbox(); });
window.addEventListener("offline", renderNet);
setInterval(flushOutbox, 20000);

// ------------------------------------------------------------------ Send ------------------
function buildPayload(forceNew = false) {
  const transcript = $("text").value.trim();
  const meta = {
    clientId: uuid(),
    inputMode: inputMode(),
    location: locationForReport(),
    capturedAt: new Date().toISOString(),
    accessibilityNoTimer: $("opt-a11y").checked,
    modoPruebaJurado: $("opt-jury").checked,
    forceNew,
    locale: "es-MX",
  };
  if (transcript) meta.transcript = transcript;
  if (!$("opt-anon").checked) {
    const c = {};
    if ($("c-name").value.trim()) c.nombreSolicitante = $("c-name").value.trim();
    if ($("c-phone").value.trim()) c.telefono = $("c-phone").value.trim();
    if (Object.keys(c).length) meta.ephemeralContact = c;
  }
  const body = { meta };
  if (state.photoB64) body.photoBase64 = state.photoB64;
  if (state.audio) { body.audioBase64 = state.audio.b64; body.audioMime = state.audio.mime; }
  return body;
}

async function send(forceNew = false) {
  const payload = buildPayload(forceNew);
  show("result");
  $("t-result").textContent = "Analizando tu reporte…";
  $("result-body").innerHTML = `<div class="loader"><img src="/img/paloma-cargando.gif" width="168" height="128" alt=""><p class="meta">Revisamos la foto y el texto para saber a qué dependencia le toca. Toma unos segundos.</p></div>`;
  if (!navigator.onLine) return queued(payload);
  try {
    const res = await api("/v1/reports", { method: "POST", body: reportForm(payload) });
    resetCapture();
    renderResult(res);
  } catch (e) {
    if (!e.status || e.status >= 500) return queued(payload);
    $("t-result").textContent = e.status === 429 ? "Espera un momento" : "No se pudo enviar";
    $("result-body").innerHTML = `<p>${esc(e.message)}</p><div class="actions"><button class="btn tonal" id="r-back">Volver a intentarlo</button></div>`;
    $("r-back").onclick = () => show("report");
  }
  announce($("t-result"));
}
$("send").addEventListener("click", () => {
  const forceNew = state.forceNext === true;
  state.forceNext = false;
  send(forceNew);
});

function queued(payload) {
  saveOutbox([...outbox(), payload]);
  resetCapture();
  $("t-result").textContent = "Guardado sin conexión";
  $("result-body").innerHTML = `<p>Tu reporte quedó en la cola del teléfono y se enviará solo al recuperar la señal. No necesitas hacer nada más.</p>
    <div class="actions"><button class="btn primary" id="r-list">Ver mis reportes</button></div>`;
  $("r-list").onclick = () => go("list");
  announce($("t-result"));
}

function resetCapture() {
  state.photoB64 = null; state.photoGps = null; state.audio = null;
  $("preview").hidden = true; $("drop").hidden = false; $("preview-media").replaceChildren(); $("text").value = ""; $("voice-status").textContent = "";
  $("voice-label").textContent = "Nota de voz"; $("photo-camera").value = ""; $("photo-gallery").value = "";
  updateSend(); renderLoc();
}

// ------------------------------------------------------------------ Result card -----------
function destLine(r) {
  const dep = r.routing.servicio ? nice(r.routing.dependencia?.split(" - ").pop() ?? "Municipio") : "Sin dependencia asignada";
  const svc = r.routing.servicio ? esc(nice(r.routing.servicio)) : "Falta asignar el servicio en SIAC";
  const place = r.place ? esc(`${nice(r.place.calle)} ${r.place.numero ?? ""}, ${nice(r.place.colonia)}`.replace(/\s+,/, ",")) : "";
  const sla = r.routing.slaDias ? ` · respuesta estimada: ${r.routing.slaDias} día${r.routing.slaDias === 1 ? "" : "s"}` : "";
  return `<div class="dest"><span class="thumb">${icon(catIcon(r.classification?.categoria))}</span><div><strong>${esc(dep)}</strong><span>${svc}</span></div></div>
    ${place || sla ? `<p class="meta">${icon("pin", "sm")} ${place}${sla}</p>` : ""}`;
}

function renderResult(r) {
  state.current = r;
  clearInterval(state.timer);
  const title = r.classification?.titulo_ciudadano ?? "Reporte";
  const pct = Math.round((r.ai?.final?.pCalibrated ?? 0) * 100);
  const outside = r.outsideMunicipality ? `<p class="notice">Tu ubicación está fuera de Celaya; usamos la ubicación de prueba y el reporte se marca como prueba.</p>` : "";

  if (r.deduplicatedIntoReportId) {
    const d = r.duplicates[0];
    const own = state.items?.some((i) => i.reportId === r.reportId);
    $("t-result").textContent = own ? "Ya lo habías reportado" : "Ya estaba reportado";
    const folio = d.folio ? ` (folio #${d.folio})` : "";
    const msg = own
      ? `<p>Este problema ya está en tus reportes${folio}. No hace falta enviarlo de nuevo; en Mis reportes verás cuando avance.</p>`
      : `<p>Un vecino ya lo reportó en tu cuadra${folio}. Sumamos tu apoyo: ahora lo respaldan <strong>${d.apoyos}</strong> ${d.apoyos === 1 ? "vecino" : "vecinos"}.</p>`;
    $("result-body").innerHTML = `${destLine(r)}${msg}
      <div class="actions"><button class="btn primary" id="r-open">Ver seguimiento</button><button class="btn tonal" id="r-new">Es otro problema distinto</button></div>`;
    $("r-open").onclick = () => openDetail(r.reportId);
    $("r-new").onclick = () => {
      state.forceNext = true;
      show("report");
      $("send-hint").hidden = false;
      $("send-hint").textContent = "Vuelve a tomar la foto: la enviaremos como un problema distinto.";
    };
    return;
  }
  if (r.routing.status === "REDIRECT_EXTERNAL") {
    $("t-result").textContent = "Esto lo atiende otra dependencia";
    const link = r.routing.redirectUrl ? `<a class="btn primary" href="${esc(r.routing.redirectUrl)}" target="_blank" rel="noopener">${r.routing.redirectUrl.startsWith("tel:") ? "Llamar ahora" : "Abrir ventanilla oficial"}</a>` : "";
    $("result-body").innerHTML = `<p>${esc(r.routing.citizenMessage)}</p>${link}`;
    return;
  }
  if (r.routing.status === "REJECTED") {
    $("t-result").textContent = "No detectamos un problema";
    $("result-body").innerHTML = `<p>${esc(r.routing.citizenMessage)}${r.pregunta ? ` ${esc(r.pregunta)}` : ""}</p><div class="actions"><button class="btn primary" id="r-retry">Intentar de nuevo</button></div>`;
    $("r-retry").onclick = () => show("report");
    return;
  }
  if (r.estado === "HALTED_FOR_CORRECTION") {
    $("t-result").textContent = r.pregunta ?? "¿Qué problema ves en la foto?";
    $("result-body").innerHTML = `${outside}<p class="meta">Elige una opción y lo enviamos.</p><div id="picker" class="picker"></div>`;
    return renderPicker(r.reportId);
  }

  const a11y = r.correctionWindowMs > 60000;
  $("t-result").textContent = `${title}`;
  $("result-body").innerHTML = `${outside}${destLine(r)}
    <p class="meta">Clasificado automáticamente · confianza ${pct}%${r.ai.decision !== "AUTO_SEND" ? ` · ${esc(r.ai.decision.replaceAll("_", " ").toLowerCase())}` : ""}</p>
    ${r.routing.status === "ROUTING_PENDING" ? `<p class="notice">${esc(r.routing.citizenMessage ?? "Tu reporte queda guardado.")}</p>` : ""}
    ${a11y ? "" : `<div class="countdown" aria-hidden="true"><i class="run" style="--ms:${r.correctionWindowMs}ms"></i></div><p class="meta" id="cd-text" aria-live="off">Enviando en ${Math.ceil(r.correctionWindowMs / 1000)} s…</p>`}
    <div class="actions">
      <button class="btn primary" id="r-send">${a11y ? "Enviar reporte" : "Enviar ahora"}</button>
      <button class="btn tonal" id="r-fix">Corregir</button>
    </div>`;
  $("r-send").onclick = () => commit(r.reportId);
  $("r-fix").onclick = () => correct(r.reportId);
  if (!a11y) {
    const end = Date.now() + r.correctionWindowMs;
    state.timer = setInterval(() => {
      const left = Math.ceil((end - Date.now()) / 1000);
      if ($("cd-text")) $("cd-text").textContent = `Enviando en ${Math.max(0, left)} s…`;
      if (left <= 0) { clearInterval(state.timer); commit(r.reportId); }
    }, 250);
  }
}

async function commit(id) {
  clearInterval(state.timer);
  $("result-body").querySelector(".actions")?.replaceChildren();
  try {
    const c = await api(`/v1/reports/${id}/commit`, { method: "POST" });
    renderCommitted(id, c);
  } catch (e) {
    $("result-body").insertAdjacentHTML("beforeend", `<p class="notice">No se pudo enviar en este momento; el sistema lo vuelve a intentar solo.</p>`);
  }
}

function renderCommitted(id, c) {
  const ok = c.estado === "RECIBIDO";
  $("t-result").textContent = ok ? "Reporte enviado" : c.estado === "PENDIENTE_CANALIZACION" ? "Reporte guardado" : "Reporte en verificación";
  const r = state.current;
  $("result-body").innerHTML = `${r ? destLine(r) : ""}
    ${ok ? `<p class="big-folio">Folio SIAC <strong>#${c.folio}</strong></p>${c.venceEl ? `<p class="meta">${icon("clock", "sm")} Respuesta estimada antes del ${esc(fmtDay(c.venceEl))}</p>` : ""}` : `<p>${c.estado === "PENDIENTE_CANALIZACION" ? "SIAC aún no tiene un servicio activo para este reporte. Queda guardado con foto y ubicación." : "Estamos confirmando el registro con SIAC."}</p>`}
    <div class="actions"><button class="btn primary" id="r-track">Ver seguimiento</button><button class="btn tonal" id="r-another">Reportar otro</button></div>`;
  $("r-track").onclick = () => openDetail(id);
  $("r-another").onclick = () => show("report");
  announce($("t-result"));
}

async function correct(id) {
  clearInterval(state.timer);
  try { await api(`/v1/reports/${id}/hold`, { method: "POST" }); } catch {}
  $("t-result").textContent = "¿Qué es el problema?";
  $("result-body").innerHTML = `<p class="meta">Elige la opción correcta y lo enviamos de inmediato.</p><div id="picker" class="picker"></div>`;
  renderPicker(id);
  announce($("t-result"));
}

async function renderPicker(id) {
  state.categorias ??= (await api("/v1/catalog/categorias")).items;
  const groups = {};
  for (const c of state.categorias) (groups[c.categoria] ??= []).push(c);
  const names = { LUMINARIA: "Alumbrado", BACHE: "Baches", ARBOL: "Árboles", BASURA_ESCOMBRO: "Basura y escombro", ANIMAL_MUERTO: "Animal muerto", RECOLECCION: "Recolección de basura", FAUNA_RIESGO: "Abejas", ESPACIO_PUBLICO: "Parques y áreas verdes", TRANSPORTE_PUBLICO: "Transporte público" };
  $("picker").innerHTML = Object.entries(groups).map(([cat, items]) =>
    `<h3>${esc(names[cat] ?? cat)}</h3>${items.map((i) => `<button type="button" data-c="${esc(cat)}" data-s="${esc(i.subtipo)}">${esc(i.titulo)}${icon("chev", "sm")}</button>`).join("")}`).join("");
  $("picker").querySelectorAll("button").forEach((b) => b.addEventListener("click", async () => {
    $("picker").innerHTML = `<p class="meta">Enviando…</p>`;
    try {
      const res = await api(`/v1/reports/${id}/correction`, { method: "POST", body: { categoria: b.dataset.c, subtipo: b.dataset.s } });
      if (state.current) state.current.routing = res.routing;
      renderCommitted(id, res);
    } catch (e) {
      $("picker").innerHTML = `<p class="notice">${esc(e.message)}</p>`;
    }
  }));
}

// ------------------------------------------------------------------ Mis reportes ----------
const ESTADO = {
  PENDING_COMMIT: ["Enviando", "warn"], COMMITTING: ["Enviando", "warn"], HALTED_FOR_CORRECTION: ["Falta un dato", "warn"], CORRECTED_READY: ["Enviando", "warn"],
  RECIBIDO: ["Recibido", "ok"], PENDIENTE_CANALIZACION: ["Pendiente", "warn"], EN_PROCESO: ["En proceso", "ok"], RESUELTO: ["Resuelto", "ok"],
  NO_PROCEDE: ["No procede", "bad"], NEEDS_RECONCILIATION: ["Verificando", "warn"],
};
const badge = (estado) => { const [t, k] = ESTADO[estado] ?? [estado, ""]; return `<span class="badge ${k}">${esc(t)}</span>`; };

function rowHtml(i) {
  const where = [nice(i.colonia), i.folio ? `#${i.folio}` : null, fmtShort(i.createdAt)].filter(Boolean).map(esc).join("  ·  ");
  return `<li><button class="row-btn" type="button" data-id="${esc(i.reportId)}">${thumbHtml(i)}
    <span class="row-info"><strong>${esc(i.tituloCiudadano)}</strong><span class="details">${where}</span><span>${badge(i.estado)}${i.apoyos > 1 ? ` <span class="meta">${i.apoyos} vecinos</span>` : ""}</span></span>
    ${icon("chev")}</button></li>`;
}
function bindRows(root) { root.querySelectorAll("[data-id]").forEach((b) => b.addEventListener("click", () => openDetail(b.dataset.id))); }

async function renderList() {
  renderNet();
  $("list").innerHTML = `<li class="empty">Cargando tus reportes…</li>`;
  try {
    const { items } = await api("/v1/reports");
    state.items = items;
    $("list").innerHTML = items.length ? items.map(rowHtml).join("") : `<li class="empty">Aún no tienes reportes. Cuando envíes uno, aquí verás su avance.</li>`;
    bindRows($("list"));
  } catch (e) {
    $("list").innerHTML = `<li class="notice">${esc(e.message)}</li>`;
  }
}
$("refresh-list").addEventListener("click", renderList);
document.querySelectorAll(".folio-search").forEach((form) => form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = form.elements.folio;
  const f = input.value.trim();
  if (!/^\d+$/.test(f)) { input.setCustomValidity("El folio solo lleva números, por ejemplo 49294."); input.reportValidity(); return; }
  input.setCustomValidity("");
  show("detail");
  setHero(null);
  $("t-detail").textContent = "Reporte";
  $("detail-folio").textContent = `# ${f}`;
  $("detail-body").innerHTML = `<p class="meta">Consultando SIAC…</p>`;
  try { renderDetail(await api(`/v1/reports/by-folio/${f}`)); } catch (err) { $("detail-body").innerHTML = `<p class="notice">${esc(err.message)}</p>`; }
}));
document.querySelectorAll(".folio-search input").forEach((i) => i.addEventListener("input", () => i.setCustomValidity("")));

// ------------------------------------------------------------------ Inicio ----------------
function renderGreeting() {
  const h = Number(new Date().toLocaleString("en-US", { hour: "numeric", hour12: false, timeZone: "America/Mexico_City" }));
  const saludo = h < 12 ? "Buenos días" : h < 19 ? "Buenas tardes" : "Buenas noches";
  const name = !$("opt-anon").checked && $("c-name").value.trim() ? `, ${$("c-name").value.trim().split(/\s+/)[0]}` : "";
  $("greet").textContent = `${saludo}${name}`;
}
async function renderHome() {
  renderGreeting();
  try {
    const { items } = await api("/v1/reports");
    state.items = items;
    $("home-recent-wrap").hidden = !items.length;
    if (!items.length) return;
    const [f, ...rest] = items;
    const src = photoUrl(f.evidenceUrl);
    $("home-featured").innerHTML = `<button class="card flash" type="button" data-id="${esc(f.reportId)}">
      <span class="photo" data-fallback="${esc(catIcon(f.categoria))}" style="display:block">${src ? `<img src="${esc(src)}" alt="">` : icon(catIcon(f.categoria))}</span>
      <span class="card-body">
        <span class="heading"><strong>${esc(f.tituloCiudadano)}</strong><span class="folio-tag">${f.folio ? `# ${f.folio}` : ""}</span></span>
        <span class="facts"><span>${icon("pin", "sm")}${esc(nice(f.colonia) || "Celaya")}</span><span>${icon("activity", "sm")}${esc((ESTADO[f.estado] ?? [f.estado])[0])}</span><span>${icon("clock", "sm")}${esc(fmtShort(f.createdAt))}</span></span>
      </span></button>`;
    $("home-rows").innerHTML = rest.slice(0, 2).map(rowHtml).join("");
    bindRows($("view-home"));
  } catch { $("home-recent-wrap").hidden = true; }
}
document.querySelectorAll("#quick .chip").forEach((c) => c.addEventListener("click", () => {
  show("report");
  if (c.dataset.text) { $("text").value = c.dataset.text; updateSend(); }
  $("text").focus();
}));
$("home-photo").addEventListener("click", () => { show("report"); $("photo-camera").click(); });
$("home-write").addEventListener("click", () => { show("report"); $("text").focus(); });

const PASO = { CAPTURADO: "Capturado", CLASIFICADO_IA: "Clasificado por IA", RECIBIDO: "Recibido en SIAC", PENDIENTE_CANALIZACION: "Guardado, sin dependencia asignada", EN_PROCESO: "En proceso", RESUELTO: "Resuelto", NO_PROCEDE: "No procede" };

function setHero(src, categoria) {
  $("detail-media").innerHTML = src ? `<img src="${esc(src)}" alt="Foto del reporte" data-hero>` : `<img class="art" src="/img/paloma.png" alt="">`;
  const img = $("detail-media").querySelector("[data-hero]");
  if (img) img.addEventListener("error", () => { $("detail-media").innerHTML = `<img class="art" src="/img/paloma.png" alt="">`; }, { once: true });
}

async function openDetail(id) {
  show("detail");
  const cached = state.items?.find((i) => i.reportId === id);
  setHero(photoUrl(cached?.evidenceUrl));
  $("t-detail").textContent = "Reporte";
  $("detail-folio").textContent = cached?.folio ? `# ${cached.folio}` : "";
  $("detail-body").innerHTML = `<p class="meta">Cargando…</p>`;
  const load = async (refresh) => {
    try { renderDetail(await api(`/v1/reports/${id}${refresh ? "?refresh=1" : ""}`)); } catch (e) { $("detail-body").innerHTML = `<p class="notice">${esc(e.message)}</p>`; }
  };
  await load(true);
  announce($("t-detail"));
  clearInterval(state.detailTimer);
  state.detailTimer = setInterval(() => load(false), 15000);
}

// SIAC's four public states (ConsultaEstatusReporteSIAC): 1 NUEVO, 2 EN PROCESO, 3 TERMINADO, 4 NO PROCEDE.
function siacStep(estado) {
  if (estado === "NO_PROCEDE") return 3;
  if (estado === "RESUELTO") return 2;
  if (estado === "EN_PROCESO") return 1;
  if (estado === "RECIBIDO" || estado === "NEEDS_RECONCILIATION") return 0;
  return -1; // aún no llega a SIAC
}
function stepperHtml(estado) {
  const cur = siacStep(estado);
  const steps = [["file", "Nuevo"], ["clock", "En proceso"], ["check", "Terminado"], ["x", "No procede"]];
  return `<ol class="stepper" aria-label="Estado en SIAC">${steps.map(([ic, label], idx) => {
    const isStop = idx === 3;
    let cls = "";
    if (idx === cur) cls = "current";
    else if (!isStop && cur !== 3 && idx < cur) cls = "done";
    else if (cur === 3 && idx === 0) cls = "done";
    return `<li class="${cls}${isStop ? " stop" : ""}"${idx === cur ? ' aria-current="step"' : ""}><span class="dot">${icon(ic)}</span>${label}</li>`;
  }).join("")}</ol>`;
}

function renderDetail(d) {
  $("t-detail").textContent = "Reporte";
  $("detail-folio").textContent = d.folio ? `# ${d.folio}` : "Sin folio aún";
  if (d.evidenceUrl && !$("detail-media").querySelector("[data-hero]")) setHero(photoUrl(d.evidenceUrl));
  const steps = d.timeline.map((s) => `<li class="${s.at ? "done" : ""}"><strong>${esc(PASO[s.paso] ?? s.paso)}</strong>
    <span class="when">${s.at ? fmtDate(s.at) : "Pendiente"}${s.detalle && s.paso !== "CLASIFICADO_IA" ? ` · ${esc(s.detalle)}` : ""}</span></li>`).join("");
  const place = d.place ? esc(`${nice(d.place.calle)} ${d.place.numero ?? ""}, ${nice(d.place.colonia)}`.replace(/\s+,/, ",")) : "Ubicación registrada en SIAC";
  $("detail-body").innerHTML = `
    ${d.tituloCiudadano ? `<p class="subject">${esc(d.tituloCiudadano)}</p>` : ""}
    <div class="place">${icon("pin")}<div><p>${place}</p><div class="rule"></div><p class="city">Celaya, Guanajuato, México</p></div></div>
    ${d.routing?.servicio ? `<div class="dest"><span class="thumb">${icon(catIcon(d.categoria))}</span><div><strong>${esc(nice(d.routing.dependencia?.split(" - ").pop() ?? ""))}</strong><span>${esc(nice(d.routing.servicio))}</span></div></div>` : ""}
    <div class="section-head" style="margin:0"><h3>Estado del reporte</h3>${badge(d.estado)}</div>
    ${stepperHtml(d.estado)}
    ${d.venceEl || d.apoyos > 1 ? `<p class="meta">${d.venceEl ? `${icon("clock", "sm")} Respuesta estimada antes del ${esc(fmtDay(d.venceEl))}` : ""}${d.venceEl && d.apoyos > 1 ? " · " : ""}${d.apoyos > 1 ? `${d.apoyos} vecinos apoyan este reporte` : ""}</p>` : ""}
    ${d.observaciones.length ? `<div><h3 style="margin-bottom:6px">Lo que dice la dependencia</h3><ul class="obs">${d.observaciones.map((o) => `<li>${esc(o)}</li>`).join("")}</ul></div>` : ""}
    <div><h3 style="margin-bottom:10px">Historial</h3><ol class="timeline">${steps}</ol></div>
    <div class="actions" style="margin-top:0">
      ${d.evidenceUrl ? `<a class="btn tonal" href="${esc(new URL(d.evidenceUrl, location.href).pathname)}" target="_blank" rel="noopener">${icon("file")}Ver ficha de evidencia</a>` : ""}
      <button class="btn primary" type="button" id="d-back">Volver</button>
    </div>
    <p class="meta" style="text-align:center">Última consulta a SIAC: ${d.ultimaConsultaSiac ? fmtDate(d.ultimaConsultaSiac) : "—"}</p>`;
  $("d-back").onclick = () => go("list");
}
$("back").addEventListener("click", () => go("list"));

// ------------------------------------------------------------------ Boot ------------------
if ("serviceWorker" in navigator && window.isSecureContext) navigator.serviceWorker.register("/sw.js").catch(() => {});
token().catch(() => {});
locate();
renderLoc();
renderNet();
renderAnon();
updateSend();
flushOutbox();
renderHome();
