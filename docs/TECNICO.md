# Celaya Reporta — documentación técnica

Implementación integral de **Celaya Reporta** para la convocatoria municipal **Celaya Innova** (`Contexto/Bases.md` y `Contexto/Manual_SIAC_API.pdf`), diseñada bajo presupuesto estricto **USD $0.00 sin tarjeta de crédito** y ejecutada de forma **100 % nativa sobre Node.js 26 (`v26.13.1`)** sin descargas externas obligatorias.

## Estructura del Monorepo (`npm workspaces`)

- `packages/contracts` (`@celaya/contracts`): Motor de esquemas compatible con Zod v4 (`z`, `z.toJSONSchema()`), enumeraciones canónicas, máquina de estados transaccional (`ReportStateSchema`), constantes de seguridad (`DENYLIST_SERVICE_IDS`, `EXCLUDED_AREA_IDS`, `BLOCKED_COLONIA_IDS`) y contratos de API/SIAC.
- `packages/siac-gateway` (`@celaya/siac-gateway`): `MunicipalGateway` con cliente SOAP 1.1 `.NET ASMX` de secuencia XSD estricta (11 nodos) y `MockGateway` respaldado por `fixtures/siac/`.
- `packages/geo` (`@celaya/geo`): Geofence municipal INEGI `11007` (Celaya), resolución geométrica de colonias, geocodificación inversa `$0` con caché `geohash-7` y `COLONIA_CANONICAL_OVERRIDES`.
- `packages/ai` (`@celaya/ai`): Consenso multimodal `$0` sin sesgo de confirmación (`rules.ts` + Gemini Flash + `calibrator.ts` + árbitro visual Groq + juez contrastivo Pixtral + Groq Whisper).
- **Actualización 8-dic (costo y calidad):** SIAC por HTTPS (`hackaton2026.celaya.gob.mx`, con el intermedio GeoTrust incluido en `trust.ts`) y respaldo automático a HTTP sin duplicar folios; Gemini con esquema JSON nativo + resolución media (−37 % tokens por foto, mismas etiquetas), modelo de respaldo ante 503 y un reintento corto; reportes de texto/voz claros se resuelven con reglas sin llamar a la IA; repositorio propio de fotos por SHA-256 (`EVIDENCE_DIR`, ETag/304) y capa `GET /v1/mapa.geojson`.
- **Actualización 12-dic (solo modelos gratis):** `AI_FREE_ONLY=true` por defecto: solo usa modelos que no gastan créditos (OpenCode `*-free`, OpenRouter `:free`, Gemma 4 en la API de Gemini, Groq/Mistral gratis); cualquier modelo de pago configurado se cambia por el gratuito equivalente. Gemini Flash solo entra con `GEMINI_FREE_TIER=true` (llave de AI Studio sin facturación). La cascada tiene un tope total de tiempo (`AI_BUDGET_MS`, 40 s) y, si ningún modelo responde, decide con reglas o le pide al vecino elegir la categoría.
- `packages/voz` (`@celaya/voz`): Guía de voz ciudadana como código: `revisarTexto()` valida las 7 reglas (trato de tú, máx. 2 oraciones, sin muletillas de IA, sin jerga de oficina, sin exclamaciones, una sola pregunta, sin plazos inventados), mensajes canónicos (push, ruteo, redirecciones, errores `mensaje`) y `preguntaFaltante()`. Una prueba revisa los textos de `apps/mobile/web`.
- `apps/api` (`@celaya/api`): BFF HTTP transaccional con persistencia SQLite/Postgres (`node:sqlite`), ventana atómica de corrección de 4 s, deduplicación espaciotemporal y ficha web SSR para cuadrillas (`GET /e/:token`).
- `apps/mobile` (`@celaya/mobile`): Cliente móvil multiplataforma (PWA móvil en puerto `8081` + configuración Expo Go / EAS APK `app.json` y `eas.json`).

## Reglas de TypeScript Nativo en Node 26 (`stripTypeScriptTypes`)

Todo el código del repositorio es ejecutado directamente por `node` (`v26.13.1`) en modo *strip-only*:

1. **Extensiones `.ts` explícitas en imports relativos:** todo import o re-export relativo debe incluir la extensión `.ts` (por ejemplo, `import { foo } from "./foo.ts";` y `export * from "./constants.ts";`). En `tsconfig.base.json` está habilitado `"allowImportingTsExtensions": true`.
2. **`import type` / `export type` obligatorios para tipos:** cualquier interfaz o alias de tipo debe importarse/exportarse con la palabra clave `type` (`import { CategoriaSchema, type Categoria } from "@celaya/contracts";`) para que Node no busque un símbolo inexistente en tiempo de ejecución.
3. **Solo sintaxis borrable (*erasable syntax*):** no usar `enum` de TypeScript ni propiedades de parámetro en constructores (`constructor(private x: number)`). Usar objetos `as const` / `z.enum([...])` y campos de clase explícitos.
4. **Validación y esquemas compartidos:** importar `{ z, ... } from "@celaya/contracts"` en todos los paquetes del workspace.

## Comandos Rápidos

```bash
# Vincular paquetes del workspace en node_modules/@celaya/*
node scripts/link-workspaces.ts

# Ejecutar suite de pruebas con el runner nativo node:test
npm test

# Levantar BFF API (puerto 3000) + App Movil (puerto 8081) en paralelo
npm run dev

# Verificación en vivo, solo lectura, contra SIAC de pruebas (nunca registra reportes)
npm run smoke:siac
```

## Estado de implementación (29-nov-2026)

| Componente | Estado | Verificación |
|---|---|---|
| `packages/contracts` | ✅ Completo | 14 pruebas |
| `packages/siac-gateway` | ✅ SOAP real con orden XSD estricto, `escapeXml`, errores normalizados (H6–H8), guardas DENYLIST/colonia 1, `MockGateway` con fixtures reales y progresión de estatus, plantilla `peticion` ASCII ≤ 480 | 24 pruebas con respuestas XML reales (`fixtures/siac/raw/`) + `npm run smoke:siac` contra `:9095` |
| `packages/geo` | ✅ Geofence (polígono **aproximado**), Photon → Nominatim con caché geohash-7, overrides H16 y similitud por trigramas sobre las 423 colonias | 9 pruebas |
| `packages/ai` | ✅ `rules.ts` es-MX, proveedores Gemini / Groq / Mistral / OpenRouter / autoalojado (OpenAI-compatible), Groq Whisper, calibrador logístico + ajuste (Platt), ECE/Brier, *circuit breaker*, caché SHA-256, cascada de 3 etapas con árbitro ciego y juez contrastivo, ruteo con DENYLIST | 38 pruebas (incluye verificación literal de las 38 rutas contra el catálogo) |
| `apps/api` | ✅ BFF fetch-style (Node hoy, portable a Workers) sobre `node:sqlite`: installs HMAC, rate limit, `POST /v1/reports` (JSON o multipart), `/commit` CAS, `/hold`, `/correction`, `GET /v1/reports[/:id][?refresh=1]`, `/by-folio/:folio`, ficha SSR `/e/:token`, demo con PIN, *sweeper* + *poller* | 14 pruebas de integración |
| `apps/mobile` (PWA) | ✅ Interfaz con el sistema visual de `Desing/Hackathon_Celaya.figcraft` (guinda `#911e3c` + dorado `#c89f5a`, Inter autoalojada, paloma de Celaya): Inicio · Seguimiento · Reportar · Ayuda · Tú. Captura foto/galería/voz/texto, GPS EXIF antes de re-encodear, tarjeta de 4 s con Corregir, modo sin temporizador, cola offline, detalle con stepper de los 4 estados SIAC, consulta de folio | Probada en ejecución (`npm run dev`) y captura headless |

**Pendiente (no hecho todavía):**
- **App Expo nativa** (`app/(tabs)/…` con expo-router): requiere `npm install` de Expo; la PWA cubre hoy el flujo completo y sirve de referencia de UX.
- **Difuminado de rostros/placas en servidor:** la IA ya devuelve `privacidad.cajas_difuminado`, pero sin un decodificador de imágenes la foto se guarda tal como llega (sin EXIF).
- **Polígonos oficiales:** el geofence 11007 y la resolución de colonia por polígono (capa PostGIS) usan aproximaciones; hay que cargar la cartografía INEGI/SEPOMEX.
- **Despliegue** (Cloudflare Workers + Supabase), **dataset y bake-off** (`evals/`), **TestFlight / APK**.
- **Primer registro real controlado** en SIAC (`PRUEBA TECNICA - NO ATENDER`) para confirmar la forma de `Column1` (supuesto S1): debe decidirlo el equipo.

Notas de operación:
- Sin llaves de IA en `.env`, la cascada opera con `rules.ts` (texto/voz) y pide selección manual solo para fotos sin texto.
- La PWA necesita HTTPS para GPS y micrófono fuera de `localhost`; desde un teléfono en la LAN usa la ubicación EXIF de la foto. Para presentaciones sin GPS abre la app con `?demo=1` (ubicación de prueba en Zona Centro; el API solo la acepta fuera de producción o con `DEMO_ADMIN_PIN` largo).

## App Android (envoltura nativa de la PWA)

`apps/android` genera un APK sin Gradle (solo `aapt2`/`javac`/`d8`/`apksigner` del SDK). Con el teléfono por USB y `npm run dev` corriendo:

```bash
apps/android/safe-build.sh install   # compila con límite térmico (1 núcleo, ciclo de trabajo, pausa a 85 °C), instala, hace `adb reverse tcp:8081` y abre la app
```

**Por Wi-Fi (sin cable):** el servidor del PWA también escucha en `https://<ip-de-la-pc>:8443` con un certificado autofirmado que genera solo (`apps/mobile/.certs/`, fuera de git). La app fija la huella SHA-256 de ese certificado y no acepta ningún otro; así la página es contexto seguro y cámara, micrófono y GPS funcionan. Hay que abrir el puerto una vez en el firewall de la PC:

```bash
sudo ufw allow from 192.168.0.0/16 to any port 8443 proto tcp
```

Orden de conexión: Wi-Fi (`https://<ip>:8443`) → USB (`http://localhost:8081` vía `adb reverse`) → pantalla "Sin conexión", donde se puede escribir la nueva IP si la PC cambió de dirección. Si borras `apps/mobile/.certs`, se genera otro certificado y hay que recompilar el APK.
