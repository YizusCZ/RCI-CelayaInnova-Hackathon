# PLAN DE IMPLEMENTACIÓN — Celaya Innova · Reporte Ciudadano Inteligente

> **Nombre de trabajo del producto:** *Celaya Reporta* (aplicación móvil multiplataforma iOS + Android)
> **Versión del plan:** v3 · domingo 29 nov 2026 (**presupuesto estricto USD $0 sin tarjeta de crédito** en desarrollo, evaluación y presentación; incorpora `Contexto/Bases.md`, auditoría en vivo H1–H17 y arquitectura transaccional multi-proveedor)
> **Fechas oficiales (`Contexto/Bases.md` §5):** desarrollo y pruebas del 25 nov al **10 dic** · **cierre de entrega 13 dic** (código + APK + acceso iOS TestFlight / Expo Go + video ≤ 3 min) · **evaluación del jurado 14 dic** · presentación ante el jurado y premiación **15 dic**.
> **Fuentes analizadas:** `Contexto/Bases.md` (convocatoria oficial), `Contexto/Manual_SIAC_API.pdf` (contrato SOAP 1.1 `.NET ASMX`) y verificación en vivo de solo lectura del endpoint de pruebas `http://td.celaya.biz:9095/WebService.asmx` (WSDL, 3 catálogos y consulta de estatus). **No se registró ningún reporte durante la auditoría.**
> **Fixtures generados:** `fixtures/siac/catalogoAreas.json`, `fixtures/siac/catalogoServiciosxArea.json`, `fixtures/siac/catalogoColonias.json` (snapshot real verificado el 29-nov-2026).

---

## 1. Resumen ejecutivo y alineación con la rúbrica

**La propuesta de valor en una frase:** el ciudadano toma **una foto**, graba **una nota de voz** o escribe una frase, y *Celaya Reporta* hace todo el trabajo **sin preguntarle a qué dependencia le toca**: valida que el punto esté en Celaya, identifica la colonia exacta del catálogo SIAC, clasifica la incidencia mediante un consenso multimodal calibrado, bloquea trámites particulares con costo, suma apoyos en duplicados vecinales, registra el folio en SIAC de forma atómica y notifica cada avance hasta su resolución.

**Principio rector v3 (`100 % $0 sin tarjeta de crédito`):** toda la solución está diseñada y verificada para construirse, evaluarse el 14 de diciembre y demostrarse en vivo el 15 de diciembre con **costo USD $0.00 y sin ingresar tarjetas bancarias** en ningún servicio (ni en modelos de IA, mapas, geocodificación, base de datos, almacenamiento CDN, tareas programadas ni ejecución en dispositivos iOS/Android).

**Arquitectura desacoplada en 3 capas:**

1. **App Móvil Multiplataforma (`apps/mobile`):** Expo SDK estándar (React Native + TypeScript), **100 % compatible con Expo Go en iOS/Android y compilable a binario nativo APK/IPA en EAS Build Free**.
2. **BFF / Orquestador Transaccional (`apps/api`):** Hono + Zod v4 sobre **Cloudflare Workers Free** (HTTPS, Cron Triggers gratuitos cada 10 min y salida HTTP hacia `:9095`), respaldado por un espejo activo en **Render Free** y persistencia geoespacial unificada en **Supabase Free** (PostgreSQL + `PostGIS` + `pg_trgm` + Storage CDN de 1 GB).
3. **Doble Adapter Simétrico (`packages/siac-gateway` y `packages/ai`):** `MunicipalGateway` (cliente SOAP 1.1 `.NET ASMX` con secuencia XSD estricta ↔ `MockGateway` alimentado por `fixtures/siac/`) y `AIProvider` (pool multi-familia `$0` ↔ pesos abiertos autoalojados ↔ conector enterprise opcional). Cambiar de proveedor o de entorno requiere únicamente actualizar una variable de entorno, sin tocar la app móvil.

**Estrategia de Inteligencia Artificial en tres niveles** (detalle técnico y protocolo de *bake-off* en §4.5):

| Nivel | Arquitectura de modelos | Costo API / requisitos | Propósito operativo |
|---|---|---|---|
| **Nivel 1 · Principal (Hackathon, Evaluación 14-dic y Piloto)** | **Consenso Multimodal `$0` sin tarjeta (`AI_STRATEGY=free_ensemble`):** `rules.ts` (< 2 ms) → **Google AI Studio Gemini Flash Free** (`responseSchema` JSON estricto, ~1 500 RPD) + calibrador logístico propio (`calibrator.ts`) → árbitro visual ciego **Groq Vision Free** (~1 000+ RPD) → desempate **Mistral Pixtral Experiment Free** → reserva **OpenRouter `:free`** (`MiMo-V2.6-Flash`, `Nemotron 3 Nano Omni`) + **Groq Whisper Free** (`whisper-large-v3-turbo`) para voz. | **USD $0.00 (estricto sin tarjeta)** · Capacidad combinada > 2 500 reportes/día | Operación íntegra durante desarrollo, *bake-off*, evaluación del jurado (14-dic) y presentación final (15-dic), sin riesgo de cargos ni sesgo de confirmación. |
| **Nivel 2 · Ruta Municipal (Soberanía de Datos en Producción)** | **Pesos Abiertos Autoalojados (`AI_STRATEGY=self_hosted`):** `MiMo-V2.6-Flash` (licencia MIT), `Pixtral 12B` (Apache 2.0) o `Hy4 Flash` (FP8/GGUF) servidos en infraestructura propia del Municipio de Celaya mediante vLLM / Ollama detrás de `openai-compat.ts`. | **USD $0.00 en APIs de terceros** (solo cómputo local municipal) | **Soberanía total de datos:** ninguna fotografía ni descripción ciudadana sale de la red del Ayuntamiento; elimina límites de cuota externos a perpetuidad. |
| **Nivel 3 · Conector Enterprise Opcional** | **Proveedor Comercial con SLA (`AI_STRATEGY=enterprise_optional`):** conexión directa vía el mismo contrato `AIProvider` hacia cuentas institucionales (Vertex AI, Azure/OpenAI o Anthropic) si el Municipio ya dispone de convenio vigente. | Según contrato institucional existente (opcional, apagado por defecto) | Flexibilidad administrativa llave en mano para la Dirección de Informática sin reescribir una sola línea de negocio ni de la aplicación móvil. |

**Alineación directa con la rúbrica oficial (`Contexto/Bases.md` §6):**

| Criterio oficial (`Bases.md` §6) | Decisiones técnicas de la v3 que maximizan el puntaje | Evidencia verificable ante el jurado |
|---|---|---|
| **Funcionalidad y Precisión de la IA (30 %)** — *"Correcta clasificación del reporte sin intervención del usuario"* | **Envío autónomo de extremo a extremo:** el ciudadano jamás elige área ni servicio. Soporte de 4 modos (`PHOTO_ONLY`, `TEXT_ONLY`, `AUDIO_ONLY`, `PHOTO_AND_TEXT`). Separación entre `observacion_objetiva` e hipótesis, calibrador logístico propio (`calibrator.ts`) y árbitro visual independiente sin sesgo de confirmación. Taxonomía en 2 anillos (`P0` obligatorio + `P1` catálogo activo) y lista negra `DENYLIST_SERVICE_IDS` (`[37, 39, 40, 59, 80]`) contra servicios particulares cobrados y citas internas. Meta: **autonomía ≥ 90 %** y **macro-F1 ≥ 0.90**. | *Leaderboard* reproducible en `evals/leaderboard.md` (partición 60/40 `dev/test`), curva de calibración ECE, matriz de confusión y trazas en vivo en `/demo`. |
| **Experiencia de Usuario / UX-UI (25 %)** — *"Facilidad de uso, accesibilidad e interfaz amigable"* | Flujo *Zero-Typing* en ~10 s con ventana de corrección de 4 s respaldada en servidor. Extracción de GPS EXIF *antes* de limpiar metadatos. **Modo Prueba Jurado** integrado y tolerancia inteligente a fotos tomadas a monitores el 14-dic (`posible_captura_pantalla`). Accesibilidad **WCAG 2.2 AA** estricta: cuando VoiceOver/TalkBack está activo desaparece el temporizador y se presenta botón explícito (criterio 2.2.1). | Demostración cronometrada (~10 s), prueba de usabilidad con 5 personas externas sin instrucciones y recorrido con lector de pantalla activo. |
| **Integración Técnica (25 %)** — *"Conexión correcta con la API y funcionamiento en iOS/Android"* | `SiacSoapGateway` con orden estricto de elementos XSD `.NET ASMX`, `escapeXml`, `parseTagValue: false`, bloqueo atómico SQL contra duplicidad de folios, estado `PENDIENTE_CANALIZACION` para Baches (`157` vacío, H2) y `NEEDS_RECONCILIATION`. Estrategia multiplataforma `$0`: **APK nativo Android** + doble vía **iOS `$0`** (TestFlight institucional + compatibilidad 100 % con **Expo Go** + firma local gratuita de 7 días). | Folio real emitido y consultado en `td.celaya.biz:9095` desde un iPhone y un Android físicos, más funcionamiento *offline-first* en modo avión. |
| **Módulo de Seguimiento e Innovación (20 %)** — *"Viabilidad real de implementación y calidad del flujo de estatus"* | Estados SIAC (`1..4`) normalizados a `RECIBIDO → EN_PROCESO → RESUELTO / NO_PROCEDE` con Cron Poller cada 10 min y notificaciones Push. Deduplicación espaciotemporal por categoría en PostGIS (`+1 apoyo`). **Ficha web SSR `GET /e/:token`** para cuadrillas (suple la falta de foto/GPS en SOAP). Costo operativo `$0` y ruta de soberanía de datos con pesos abiertos. | Notificación Push en vivo al cambiar estatus, vista de la ficha `/e/:token` de operador municipal y arquitectura lista para producción sin tocar SIAC. |

---

## 2. Auditoría de `Contexto/` y supuestos técnicos

### 2.1 Qué contiene `Contexto/` e implicaciones arquitectónicas en v3 (`$0 sin tarjeta`)

| Archivo | Contenido clave |
|---|---|
| **`Contexto/Bases.md`** | Convocatoria oficial del Gobierno Municipal de Celaya (*"Celaya Innova — Reporte Ciudadano Inteligente"*). Objetivo: app móvil funcional iOS + Android con IA que **dirija automáticamente** el reporte a la dependencia correspondiente. Participan estudiantes activos de nivel medio superior o superior en Celaya en **equipos de 2 a 4 integrantes**. Requisitos obligatorios (§3): multiplataforma iOS/Android, integración con la API municipal, interfaz 100 % intuitiva donde el usuario no necesita saber qué dependencia resuelve, IA que evalúe **"la descripción o foto"** y módulo de seguimiento (*"Recibido, En proceso, Resuelto"*). Lista 6 incidencias cotidianas de ejemplo (§4), cronograma oficial del 25-nov al 15-dic (§5), jurado de 4 integrantes (**2 del Gobierno Municipal + 2 del sector académico/científico**) y criterios ponderados (§6). Advierte que si los proyectos no cumplen las especificaciones, *"la premiación se considerará desierta"*. |
| **`Contexto/Manual_SIAC_API.pdf`** | Guía oficial de integración SOAP 1.1 sobre `http://td.celaya.biz:9095/WebService.asmx` (`namespace` `http://siacApp.gob/`): consulta de 3 catálogos (`catalogoAreas`, `catalogoServiciosxArea`, `catalogoColonias`), registro de reporte (`RegistraReporteSIAC` → folio `Column1`), seguimiento (`ConsultaEstatusReporteSIAC` → códigos `1..4`) y redirección especial de reportes de agua potable/drenaje al portal de **JUMAPA**. |

**Implicaciones directas de `Bases.md` y de la restricción `$0 estricto sin tarjeta` que gobiernan esta v3:**

1. **"Sin intervención del usuario"** (`Bases.md` §6, criterio IA = 30 %): el ciudadano jamás elige dependencia ni categoría de un formulario. Al tomar la foto o dictar/escribir el problema, el sistema clasifica y programa el envío autónomo con una ventana de deshacer/corrección de **4 segundos**, respaldada en la v3 por una **máquina de estados transaccional en Postgres (`PENDING_COMMIT`)** libre de condiciones de carrera en entornos serverless (§5.2). Cuando un caso es ambiguo, la cascada escala automáticamente a proveedores multimodales independientes de distinta familia en vez de preguntarle al ciudadano; el selector manual solo existe como último recurso sin conexión ni coincidencia léxica, o cuando el usuario toca voluntariamente *"Corregir"*.
2. **"Evaluar la descripción o foto"** (`Bases.md` §3): se soportan de extremo a extremo cuatro modos explícitos (`PHOTO_ONLY`, `TEXT_ONLY`, `AUDIO_ONLY`, `PHOTO_AND_TEXT`). Cuando el usuario elige una foto desde la galería, la app extrae las coordenadas GPS del EXIF en el dispositivo **antes** de eliminar los metadatos privados (§5.1).
3. **Presupuesto `$0 estricto sin tarjeta de crédito`** (equipo estudiantil de 2 a 4 personas, `Bases.md` §2): se eliminan por completo las dependencias con cobro o tarjeta obligatoria (sin Claude/Anthropic obligatorio, sin Jev de pago, sin recargas en OpenRouter, sin Vercel Pro para crons de 10 min, sin Cloudflare R2 que exige método de pago y sin Google Maps Platform que exige cuenta de facturación). Toda la infraestructura corre en capas gratuitas verificadas sin tarjeta: **Cloudflare Workers Free** (Hono + Cron `*/10 * * * *`), **Supabase Free** (Postgres + `PostGIS` + `pg_trgm` + Storage CDN de 1 GB), **MapLibre GL + OpenFreeMap** y un **Pool IA Multimodal `$0`** multi-proveedor (§4.2 y §4.5).
4. **Estrategia iOS de doble vía `$0` (`Bases.md` §3 y §5):** dado que la cuenta individual de Apple Developer cuesta USD $99/año con tarjeta y exige mayoría de edad, el cumplimiento multiplataforma en iOS se blinda desde el Día 0 por dos vías simultáneas y sin costo:
   - **Vía institucional `$0` (TestFlight):** solicitud el Día 0 al *iOS Developer University Program / Apple Developer Program* de la institución educativa del equipo en Celaya (o cuenta facilitada por los organizadores) para distribuir vía TestFlight con EAS Build Free.
   - **Garantía técnica `$0` autónoma (100 % compatible con Expo Go + sideload gratuito de 7 días):** el cliente móvil usa exclusivamente módulos estándar del SDK de Expo compatibles con **Expo Go** (evitando paquetes nativos que rompen el cliente estándar como `react-native-mlkit-face-detection`, `expo-speech-recognition` o `react-native-mmkv`). Así, cualquier juez con iPhone abre la app nativa al instante escaneando el canal público de **Expo Go (`eas update`)**, y además el equipo lleva el `.ipa` nativo firmado sin costo mediante **Xcode Personal Team / Sideloadly** (vigencia gratuita de 7 días, renovada el 12–13 de diciembre para cubrir entrega, evaluación del 14-dic y presentación en vivo del 15-dic).
5. **El 14 de diciembre es día de evaluación activa del jurado, no colchón (`Bases.md` §5):** el periodo de desarrollo cierra el **10 de diciembre** y la entrega definitiva es el **13 de diciembre**. El lunes 14 el jurado probará los entregables desde oficina o campo (incluyendo posibles fotos tomadas al monitor de una laptop o imágenes de prueba). Del 13 al 15 de diciembre el backend permanece congelado, con espejo activo, cuotas protegidas por caché `SHA-256`, defensa anti-abuso (`installToken` HMAC) y una política de validación que **no bloquea fotos reales de incidencias tomadas a una pantalla** durante la evaluación (`posible_captura_pantalla`, §5.1).
6. **Jurado mixto (2 Gobierno Municipal + 2 Academia/Ciencia, `Bases.md` §6):** para los representantes municipales priorizamos viabilidad financiera (`$0` en operación inicial), bloqueo estricto de servicios con costo al ciudadano (`DENYLIST_SERVICE_IDS`, H13), ficha web lista para cuadrillas (`GET /e/:token`) y soberanía de datos mediante ruta de autoalojamiento abierto; para los representantes académicos aportamos un ensamble multi-familia sin sesgo de confirmación, calibración logística propia (`calibrator.ts` con ECE y Brier Score medidos) y partición estricta *dev/test* (§4.5 y §7).
7. **Verificación post Kick-off (25 nov, `Bases.md` §5):** confirmar con el comité organizador que `Manual_SIAC_API.pdf` y `http://td.celaya.biz:9095/WebService.asmx` constituyen la totalidad de accesos entregados en el arranque, sin llaves adicionales fuera de banda.

**Checklist de cumplimiento obligatorio de `Bases.md` §3 y §5 (evita la *"premiación desierta"* de §6):**

| Requisito obligatorio (`Bases.md`) | Cómo se cumple en v3 (`$0 sin tarjeta`) | Evidencia verificable |
|---|---|---|
| **Multiplataforma operativa en iOS y Android** (§3) | Expo SDK estándar compatible al 100 % con **Expo Go** en iOS/Android + **APK standalone** vía EAS Build Free + vía institucional TestFlight / `.ipa` firmado gratis por 7 días | Ejecución real en ≥ 1 iPhone (Expo Go + `.ipa`/TestFlight) y ≥ 2 teléfonos Android (APK nativo) |
| **Integración con API municipal** (§3) | Adapter `SiacSoapGateway` en Hono HTTPS hacia SIAC `:9095` con orden XSD estricto (H17), manejo de errores SOAP y fallback `MockGateway` con snapshots reales | Folio `Column1` real emitido y consultado en `ConsultaEstatusReporteSIAC` |
| **Interfaz 100 % intuitiva; usuario ignora qué dependencia resuelve** (§3) | Captura *Zero-Typing* (cámara, voz o texto); nunca se exponen las 24 filas de áreas (23 claves únicas) ni los 147 servicios del organigrama municipal | Prueba de usabilidad a ciegas con 5 ciudadanos externos sin instrucciones previas |
| **IA evalúa descripción o foto y enruta automáticamente** (§3 y §6) | Ensamble multimodal `$0` multi-familia (`AI_STRATEGY=free_ensemble`) + `calibrator.ts` + máquina transaccional de envío autónomo (`PENDING_COMMIT` → `RECIBIDO`) en los 4 modos de entrada | `evals/leaderboard.md` desglosado por modo de entrada, tasa de autonomía ≥ 90 % y matriz de confusión |
| **Módulo de seguimiento (*Recibido, En proceso, Resuelto*)** (§3) | Línea de tiempo ciudadana mapeada desde SIAC (`1..4`), Cron Trigger cada 10 min en Cloudflare Workers, refresco bajo demanda y notificaciones Expo Push | Notificación push y transición de estatus demostradas de extremo a extremo |
| **Entregables del 13 de diciembre: código, ejecutable y video** (§5) | Tag `v1.0.0-hackathon`, APK instalable en GitHub Release, acceso iOS (TestFlight institucional + QR público Expo Go + guía `.ipa`) y video demostrativo ≤ 3 min | Checklist de cierre del 13-dic completado al 100 % (§6) |

---

### 2.2 Contrato documentado en `Manual_SIAC_API.pdf`

El servicio municipal opera sobre **SOAP 1.1** en `http://td.celaya.biz:9095/WebService.asmx` con `targetNamespace` `http://siacApp.gob/`. Todas las respuestas envuelven una cadena de texto JSON dentro del nodo XML `<*Result>`:

| Operación (`SOAPAction: http://siacApp.gob/<Operación>`) | Parámetros XML de entrada (orden WSDL) | Respuesta (JSON serializado como texto dentro del XML) |
|---|---|---|
| `ConsultaCatalogosSIAC` (`catalogoAreas`) | `<nombreCatalogo>catalogoAreas</nombreCatalogo>` + `<calveArea></calveArea>` | `{"Table":[{"claveArea":106,"nombre":"ReportedeAseoPublico"}, ...]}` |
| `ConsultaCatalogosSIAC` (`catalogoServiciosxArea`) | `<nombreCatalogo>catalogoServiciosxArea</nombreCatalogo>` + `<calveArea>{claveArea}</calveArea>` *(sic: literal **`calveArea`** en el WSDL)* | `{"Table":[{"claveServicio":57,"servicio":"INSPECCION","descripcion":"...","tiempoRespuesta":"5","Direccion":"...","Departamento":"..."}]}` |
| `ConsultaCatalogosSIAC` (`catalogoColonias`) | `<nombreCatalogo>catalogoColonias</nombreCatalogo>` + `<calveArea></calveArea>` | `{"Table":[{"claveColonia":2,"Colonia":"ZONA CENTRO"}, ...]}` |
| `RegistraReporteSIAC` | Secuencia estricta de 11 nodos `string`: `claveServicio`, `claveColonia`, `calle`, `numero`, `entrecalle1`, `entrecalle2`, `peticion`, `nombreSolicitante`, `domicilioSolicitante`, `telefono`, `mail` | JSON con `Column1` = **folio entero** del reporte para seguimiento |
| `ConsultaEstatusReporteSIAC` | `<Column1>{folio}</Column1>` | Historial con código de estatus documentado: `1` `NUEVO` · `2` `EN PROCESO` · `3` `TERMINADO` · `4` `NO PROCEDE` |

**Caso especial documentado en el manual (pág. 2 — JUMAPA):** las incidencias de agua potable, falta de suministro, fugas o drenaje **no se registran en SIAC**; deben canalizarse al portal oficial de la Junta Municipal de Agua Potable y Alcantarillado de Celaya: `http://ventanillavirtual.jumapacelaya.gob.mx/noagua`.

---

### 2.3 Hallazgos verificados en vivo y en `fixtures/siac/` (`H1–H17`) que el manual no documenta

La auditoría cruzada de solo lectura sobre el endpoint `http://td.celaya.biz:9095/WebService.asmx` y la inspección programática de `fixtures/siac/catalogoAreas.json`, `catalogoServiciosxArea.json` y `catalogoColonias.json` revelaron **17 comportamientos críticos** que determinan el diseño defensivo del sistema:

| # | Hallazgo verificado | Impacto técnico y operativo | Decisión de ingeniería en v3 |
|---|---|---|---|
| **H1** | **El endpoint SIAC usa `http://` plano en el puerto no estándar `:9095` (sin TLS).** iOS (*App Transport Security*) y Android 9+ bloquean tráfico HTTP en texto claro por defecto. | La app móvil no puede ni debe invocar a SIAC directamente; además, algunos PaaS restringen puertos salientes distintos de `80/443`. | Todo el tráfico pasa por el **BFF Hono sobre HTTPS** (Cloudflare Workers Free + espejo en Render Free, validando salida a `:9095` en el Sprint 0). |
| **H2** | **16 de las 23 áreas únicas devuelven `catalogoServiciosxArea = []`, incluida Baches (`157 ReportedeBaches`).** De 24 filas de áreas (23 claves únicas), también vienen vacías `13, 29, 30, 39, 42, 58, 86, 104, 107, 130, 139, 140, 141, 142, 181`. Solo **7 áreas** (`109`, `105`, `106`, `14`, `19`, `82`, `123`) exponen los **147 servicios** totales del entorno de pruebas. | **Baches (`Bases.md` §4) no tiene `claveServicio` registrable en pruebas.** Enviar un bache a otra área contaminaría métricas y operatividad municipal. | Se persiste con `routing_status = 'ROUTING_PENDING'` y `estado = 'PENDIENTE_CANALIZACION'` (`folio = null`), reintentando automáticamente al sincronizar catálogos. **Jamás se rutea a una dependencia equivocada.** En `MockGateway` se señaliza explícitamente un servicio sintético `157/9001` (`[MOCK]`). |
| **H3** | **No existe un servicio explícito para *"animales muertos"* en vía pública.** | Una de las 6 problemáticas de `Bases.md` §4 carece de etiqueta propia en el catálogo. | Se rutea a Aseo Público `106 / 62` (`"OTROS(Aseo Publico)"`, SLA 1 día) anteponiendo `[ANIMAL MUERTO]` en `peticion`, sujeto a confirmación del Día 0 con organizadores. |
| **H4** | **`claveArea = 105` aparece duplicada en `catalogoAreas`** (`"ReportedeEcologia"` y `"ReportedeParquesyJardines"`), devolviendo exactamente los mismos 26 servicios del departamento `PARQUES Y JARDINES`. | Duplicidad al indexar catálogos si se asume unicidad por fila. | Deduplicación por `claveArea` en `catalog_cache`; el ciudadano nunca interactúa con áreas crudas. |
| **H5** | **`catalogoColonias` carece de coordenadas y código postal, e incluye un placeholder inválido.** El endpoint en vivo entrega **424 filas** incluyendo `claveColonia = 1` (`" SELECCIONE UNA COLONIA"`); el snapshot depurado en `fixtures/siac/catalogoColonias.json` conserva **423 colonias válidas** (`claveColonia` de `2` a `973`). | No es posible resolver la colonia solo con el catálogo SIAC, y enviar `claveColonia = 1` registra una ubicación nula. | **GeoResolver `$0` en 3 capas** (§5.5): geofence municipal `11007` → polígonos SEPOMEX/INEGI en PostGIS → Photon/Nominatim cacheado por `geohash-7` + alias canónicos + `pg_trgm`. Bloqueo duro `CHECK (clave_colonia <> 1)`. |
| **H6** | **`ConsultaEstatusReporteSIAC` devuelve múltiples filas históricas por folio**, con el campo `"fecha Captura"` **con espacio intermedio** y marcas temporales sin zona horaria. | Eventos duplicados en la línea de tiempo o desfase de horas en UTC. | Deduplicación por `(estatus, fechaModificacion)` conservando observaciones no vacías e interpretando fechas explícitamente en `America/Mexico_City`. |
| **H7** | **Folio inexistente devuelve `{"Table":[]}`, pero un folio no numérico provoca `SOAP Fault` HTTP 500 con *stack trace* interno de `.NET`.** | Riesgo de fuga de detalles internos del servidor municipal y fallos de parseo. | Validación estricta `z.coerce.number().int().positive()` antes de construir el XML; cualquier `faultstring` se redacta en logs internos y nunca sale al cliente. |
| **H8** | **Tres modos de error heterogéneos en SOAP:** catálogo inexistente devuelve texto `"null"`, operación inválida devuelve `soap:Client` HTTP 500 y fallos de red cortan el socket. | Un parser ingenuo colapsa con excepciones no tipadas. | Jerarquía unificada `SiacError { kind: 'FAULT' \| 'EMPTY' \| 'NULL' \| 'HTTP' \| 'TIMEOUT' \| 'PARSE' }`. |
| **H9** | **Latencia observada de `0.4 s` a `1.9 s` por petición SOAP** en el endpoint `:9095`. | Consultar catálogos en tiempo real penalizaría el presupuesto de latencia de captura (`p95 ≤ 6 s`). | Catálogos cacheados 24 h en Postgres/memoria; el registro de un reporte realiza **una única llamada SOAP** fuera del camino crítico de clasificación. |
| **H10** | **`RegistraReporteSIAC` no posee parámetros para fotografía ni coordenadas GPS (`lat/lng`).** | La cuadrilla municipal perdería la evidencia visual y el punto exacto del incidente. | Se inyectan en `peticion` las coordenadas GPS redondeadas a 5 decimales y un enlace corto no adivinable a la **ficha web SSR de evidencia `GET /e/:token`** (§5.3). |
| **H11** | **`tiempoRespuesta` contiene texto heterogéneo o vacío.** En los 147 servicios del snapshot hay **69 cadenas vacías `""`**, **4 valores truncados `"10 DÍ"`** y en respuestas crudas espacios finales (`"10   "`) o `null`. | Cálculo roto de fecha estimada de atención (`venceEl`) si se asume entero limpio. | Parser tolerante (`/^(\d+)/`) con unidad asumida en **días naturales**; si viene vacío (`""`), `slaDias = null` y la UI muestra *"Tiempo sujeto a programación municipal"*. |
| **H12** | **Las restricciones internas del *stored procedure* de `RegistraReporteSIAC` no están documentadas** (longitudes `VARCHAR`, obligatoriedad de teléfono/correo). | Riesgo de truncamiento silencioso o error SQL al registrar textos largos o ciudadanos anónimos. | Una prueba controlada el Día 1 (`PRUEBA TECNICA - NO ATENDER`), truncado duro de `peticion` a `≤ 480` caracteres, calles a `≤ 100` caracteres y valores por defecto institucionales para reportes anónimos (S2). |
| **H13** | **Existen servicios particulares CON COSTO y áreas internas/administrativas mezclados en `catalogoServiciosxArea.json`.** En el área `105` aparecen `37` (*"RECOLECCION PODA DE RAMAS Y PASTO A PARTICULARES"* — *"CON COSTO POR METRO CUBICO"*), `39` (*"COTIZACION DE PODA Y/O TALA DE ARBOLES EN PREDIOS PARTICULARES"* — *"CON COSTO POR HORA"*) y `40` (*"COTIZACION DE LIMPIEZA DE LOTES BALDIOS (PREDIO PARTICULAR)"*); en `106` aparece `59` (*"SERVICIO DE RECOLECCION ESPECIAL (COMERCIOS E INDUSTRIAS)"* — *"SERVICIOS PAGADOS"*). Además, las áreas `19` (*Juventud*, 53 talleres/concursos), `82` (*Vivienda*, 9 licencias de construcción/anuncios) y `123` (*Turismo*, `80` *"Citas con el Dirección\u00a0"*) no son incidencias de vía pública. | Si la IA rutea por similitud semántica un árbol o basura hacia `37, 39, 40` o `59`, **generaría una solicitud de servicio cobrado al ciudadano sin su consentimiento**. | Lista negra inmutable `DENYLIST_SERVICE_IDS = new Set([37, 39, 40, 59, 80])`, exclusión de áreas administrativas `EXCLUDED_AREA_IDS = new Set([19, 82, 123])`, restricción `CHECK` en Postgres y test de CI obligatorio. Si el reporte corresponde a un predio privado, la IA devuelve `fuera_de_alcance = 'PREDIO_PRIVADO_CON_COSTO'` e informa sin enviar a SIAC. |
| **H14** | **En Alumbrado (`109`), `claveServicio = 3` (*"Circuito Apagado"*, SLA `1` día) supera a `153` (SLA vacío `""`) para apagones de cuadra.** `109/3` especifica *"Más de 3 lámparas consecutivas"* con atención en 24 h, mientras que `109/153` (*"LUMINARIAS SIN FUNCIONAMIENTO EN CUALQUIER VIALIDAD"*) carece de SLA. También existen `109/6` (*"Colocación de cristal"* — *"Lámparas sin cristal"*, SLA `5`) y `109/11` (*"Enderezar ancla"* — *"Poste ladeado"*, SLA `5`). | Usar `153` en apagones generales pierde prioridad operativa de 1 día para toda una calle a oscuras. | Se incorpora `CIRCUITO_APAGADO → 109/3` (SLA 1 día) junto con `LAMPARA_SIN_CRISTAL → 109/6` y `POSTE_LADEADO → 109/11` en el Anillo P0, dejando `109/153` solo como fallback secundario (§5.4). |
| **H15** | **Servicios cuadruplicados y espacios no separables (`\u00a0`) en `catalogoServiciosxArea.json`.** En `105`, `"RETIRO DE ENJAMBRES DE ABEJAS "` (con espacio al final y `tiempoRespuesta = "10 DÍ"`) está repetido **4 veces** (`claveServicio` `149, 150, 151, 152`: dos para *"VIALIDAD PUBLICA "* y dos para *"ZONAS PUBLICA "*). Asimismo, `82/143` (`"L A \u00a0VIA PUBLICA"`) y `123/80` (`"Citas con el Dirección\u00a0"`) contienen `NBSP`. | Resolución no determinista si se busca solo por nombre del servicio. | Normalización canónica (`NFKD`, reemplazo de `[\s\u00a0]+` por espacio simple y `trim()`) y regla de desempate determinista que elige siempre el **menor `claveServicio` activo** (`105/149` para `ENJAMBRE_ABEJAS`). |
| **H16** | **Colisiones exactas, variantes ortográficas y cadenas sucias en `catalogoColonias.json` (423 colonias).** Se verificaron: (a) **duplicados exactos** con distinto ID: `"LAS INSURGENTES"` (`962` y `963`, además de `"INSURGENTES"` `9`) y `"LAS MARGARITAS"` (`35` y `964`); (b) **variantes ortográficas**: `"RESURECCIÓN"` (`18`) vs `"RESURRECCIÓN"` (`959`), y `"EXCELARIS"` (`956`) vs `"FRACC. EXELARIS"` (`148`); (c) **colisiones por prefijo/doble espacio**: `"COL.  LA CRUZ"` (`387`) vs `"LA CRUZ"` (`300`), `"COL. LA AURORA"` (`395`) vs `"LA AURORA"` (`332`), `"COL. MONTE BLANCO"` (`60`) vs `"MONTE BLANCO"` (`343`), `"COL. SANTA ANITA"` (`314`) vs `"SANTA ANITA"` (`373`), y fraccionamientos seccionados como `"VILLAS DEL BAJIO"` (`241, 954, 256, 259, 260, 269`); (d) **11 colonias con espacios sucios o minúsculas**, como `800` `"LOS ARENALES                  "` (18 espacios finales) y `955` `"unidad habitacional miguel aleman "`. | Un *fuzzy match* directo sin curación oscila entre IDs duplicados o confunde `"Centro"` con `"JARDINES DEL CENTRO"` (`196`) en vez de `"ZONA CENTRO"` (`2`). | Tabla determinista `COLONIA_CANONICAL_OVERRIDES` verificada contra `catalogoColonias.json` (§5.5) aplicada antes de `pg_trgm`, limpieza de prefijos (`COL.`, `FRACC.`, `UNID. HAB.`, `CONJ. HAB.`) y desempate estable por menor `claveColonia`. |
| **H17** | **Sensibilidad de `.NET ASMX` al orden XSD, parseo numérico XML y codificación de `peticion`.** En servicios `.NET` con `XmlSerializer`, los elementos de `<RegistraReporteSIAC>` forman un `<xsd:sequence>`: cualquier nodo fuera del orden exacto del WSDL es ignorado silenciosamente como `null`. Además, `fast-xml-parser` con `parseTagValue: true` intenta convertir cadenas numéricas antes de extraer el JSON, y caracteres Unicode como puntos medios (`·`), rayas largas (`—`) o emojis suelen corromperse (*mojibake*) en columnas `VARCHAR` Latin-1 de SQL Server. | Campos vacíos silenciosos en SIAC, folios mal parseados o texto ilegible para el operador municipal. | Serializador XML de plantilla fija con los **11 nodos en orden estricto WSDL** y `escapeXml()`; `XMLParser({ parseTagValue: false })` seguido de `JSON.parse()` sobre el texto crudo de `*Result`; y plantilla `peticion` **100 % ASCII/Latin-1 segura** (`\|`, `-`, sin `·` ni emojis, ≤ 480 chars, §5.3). |

---

### 2.4 Preguntas a organizadores (Día 0, sin bloquear el desarrollo)

1. **Huecos de catálogo (H2 y H3):** ¿Se habilitará al menos un `claveServicio` activo en `claveArea = 157` (*ReportedeBaches*) en el entorno de pruebas, y confirmamos `106 / 62` (*OTROS Aseo Público*) como destino oficial para *animales muertos*?
2. **Protocolo de pruebas en `:9095`:** ¿Podemos ejecutar registros controlados con el prefijo `PRUEBA TECNICA - NO ATENDER` durante el desarrollo y la evaluación del 14-dic, o existe una ventana de limpieza en base de datos?
3. **Esquema exacto de `RegistraReporteSIACResult` y límites SQL (H12):** ¿Cuál es el JSON literal devuelto al registrar (ej. `{"Table":[{"Column1":49294}]}`), cuál es la longitud máxima de `peticion` y se admiten reportes ciudadanos con datos de contacto genéricos/anónimos?
4. **Evidencia fotográfica para cuadrillas (H10):** ¿Es válido incluir en `peticion` el enlace corto HTTPS a nuestra ficha pública sin PII (`GET /e/:token`) junto con las coordenadas GPS?
5. **Catálogos duplicados (H4, H15, H16):** En casos con IDs repetidos (`105` Ecología/Parques, abejas `149–152`, `LAS INSURGENTES` `962/963`, `LAS MARGARITAS` `35/964`), ¿existe preferencia por el ID menor o el mayor?
6. **Infraestructura de producción:** ¿El endpoint productivo contará con HTTPS en puerto `443` o mantendrá `:9095`? ¿La unidad de `tiempoRespuesta` corresponde a días hábiles o naturales?
7. **Distribución iOS y dinámica de evaluación del 14 de diciembre:** ¿La convocatoria o nuestras instituciones educativas cuentan con acceso al *iOS Developer University Program* para TestFlight, o el jurado evaluará iOS también mediante Expo Go / video / dispositivo en presentación? ¿Evaluarán desde oficina en Celaya o desde otras ubicaciones?

---

### 2.5 Supuestos técnicos (`S1–S6`) para avanzar desde el Día 0 sin bloqueos

- **S1 — Extracción defensiva del folio (`Column1`):** se asume que `RegistraReporteSIACResult` contiene un JSON del tipo `{"Table":[{"Column1": 49294}]}` (o equivalente numérico en cadena). El parser extrae `Column1` de forma tolerante (`Number.parseInt(String(row.Column1), 10)`) y lanza `SiacError{kind: 'PARSE'}` auditable si no obtiene un entero positivo.
- **S2 — Anonimato ciudadano por defecto:** el reporte no exige registro ni datos personales al usuario. Si el ciudadano mantiene el modo anónimo (por defecto), el BFF envía a SIAC valores institucionales válidos (`nombreSolicitante = "CIUDADANO APP CELAYA REPORTA"`, `domicilioSolicitante = "REPORTE MOVIL GEORREFERENCIADO"`, `telefono = "0000000000"`, `mail = "reportes@celayareporta.mx"`).
- **S3 — Resolución resiliente frente a cambios de IDs entre pruebas y producción:** el ruteo nunca depende solo de IDs mágicos; valida contra el catálogo vigente normalizado, aplica `DENYLIST_SERVICE_IDS` (`[37, 39, 40, 59, 80]`) y `claveColonia ≠ 1`, y desempata determinísticamente por el menor ID activo.
- **S4 — Alcance funcional en dos anillos:** el **Anillo P0** cubre al 100 % las 6 problemáticas de `Bases.md` §4 (incluyendo `109/3 Circuito Apagado` y manejo limpio `PENDIENTE_CANALIZACION` para `157` Baches en pruebas); el **Anillo P1** amplía cobertura real sobre servicios públicos activos y gratuitos de `105` (abejas, juegos, áreas verdes, camellones, graffiti en puentes) y `14` (transporte público `63–74`), redirigiendo sin ensuciar SIAC los casos de JUMAPA, 911, CFE y predios privados con costo.
- **S5 — Volatilidad de cuotas gratuitas de IA controlada por diseño:** los límites sin tarjeta de Gemini AI Studio Free, Groq Free, Mistral Experiment y OpenRouter `:free` se verificaron al 29-nov-2026 (descartando *Hy4 Flash*, cuya promoción gratuita vence el 30-nov-2026). El sistema nunca depende de un único proveedor: opera sobre un pool multi-familia con *circuit breaker* en Postgres, caché `SHA-256` y re-verificación programada el 11-dic.
- **S6 — Salida de red garantizada hacia `:9095`:** en el Sprint 0 se valida mediante prueba de humo de solo lectura (`?WSDL`) que Cloudflare Workers Free y el espejo en Render Free alcancen `http://td.celaya.biz:9095/WebService.asmx`; si existiera filtrado por IP geográfica o puerto no estándar, se enruta únicamente la llamada SOAP a través de un conector ligero con `cloudflared` sin alterar contratos ni cliente móvil.

---

## 3. Oportunidades de innovación (UX, código, datos e IA)

| # | Dimensión | Enfoque tradicional / v1–v2 convencional | Nuestra propuesta en *Celaya Reporta* v3 | Impacto directo en evaluación y operación |
|---|---|---|---|---|
| 1 | **Captura *Zero-Typing*** | Formulario burocrático de 11 campos: elegir entre 24 filas de áreas → servicio → 423 colonias → calle y referencias. | **Foto, voz o texto + GPS automático** (`PHOTO_ONLY`, `AUDIO_ONLY`, `TEXT_ONLY`, `PHOTO_AND_TEXT`). Cero campos obligatorios. | Reduce el reporte de ~3 minutos a **~10 segundos** desde la calle. |
| 2 | **Ruteo autónomo transaccional** | El usuario confirma manualmente la dependencia o un temporizador en memoria serverless pierde/duplica el envío. | **La IA decide y confirma sola** mediante una **FSM atómica en Postgres** (`PENDING_COMMIT → COMMITTING → RECIBIDO`) con ventana de 4 s para corregir y *Cron Sweeper* de respaldo. | Cumple literalmente *"sin intervención del usuario"* con **cero condiciones de carrera** y cero folios duplicados. |
| 3 | **Consenso IA `$0` sin sesgo de confirmación** | Un solo modelo caja negra o cascadas donde el modelo 2 solo lee el texto generado por el modelo 1. | **Inventario visual objetivo + `calibrator.ts` (Platt Scaling) + árbitro ciego de otra familia** que recibe únicamente la foto cruda y la frase original del ciudadano. | Rigor científico defendible ante el jurado académico (ECE y macro-F1 medidos sin fuga de información). |
| 4 | **Soberanía de datos y costo `$0`** | Dependencia perpetua de APIs pagadas con tarjeta de crédito o entrega irrestricta de datos ciudadanos. | **Pool 100 % `$0` sin tarjeta** (> 2 500 req/día) para el piloto y **ruta inmediata a pesos abiertos autoalojados** (`MiMo-V2.6-Flash` MIT, `Pixtral` Apache 2.0) en servidores municipales. | Viabilidad presupuestal inmediata para el Ayuntamiento y control soberano sobre la información pública. |
| 5 | **GeoResolver de 3 capas `$0`** | Selector alfabético de 423 colonias con duplicados (`LAS INSURGENTES` `962`/`963`) o geocodificación de pago. | **Geofence `11007` Celaya + cruce `ST_Contains` sobre polígonos SEPOMEX/INEGI en PostGIS (0 ms) + Photon/Nominatim (`geohash-7`) + overrides canónicos** (`ZONA CENTRO` → `2`). | Resuelve colonia y entrecalles sin teclear, a costo `$0` y sin caer en `claveColonia = 1` ni IDs ambiguos. |
| 6 | **Deduplicación sensible a la categoría** | Crear 20 folios idénticos del mismo bache o aplicar un radio fijo arbitrario que mezcla problemas distintos. | **Ventanas espaciotemporales por física del problema en PostGIS** (`≤ 25 m` bache/lámpara, `≤ 120 m` circuito apagado `109/3`, misma `calle + claveColonia` en `18 h` para recolección). | Suma **"+1 apoyo vecinal"** automáticamente, prioriza por impacto social y evita saturar las cuadrillas de SIAC. |
| 7 | **Escudo contra cobros sorpresa (`DENYLIST`)** | Exponer todo el catálogo SIAC al clasificador, incluyendo cotizaciones pagadas por m³ o por hora (`37, 39, 40, 59`) y citas internas (`80`). | **Lista negra inmutable `DENYLIST_SERVICE_IDS` (`[37, 39, 40, 59, 80]`) verificada en CI y runtime**, más orientación clara para predios privados, fugas JUMAPA y emergencias `911`. | Evita que un reporte ciudadano de buena fe genere una orden de cobro particular o llegue a un área interna (`19, 82, 123`). |
| 8 | **Ficha SSR de evidencia para cuadrillas** | `RegistraReporteSIAC` no admite ni fotografía ni coordenadas GPS (H10), obligando a buscar el desperfecto a ciegas. | **Enlace corto opaco `GET /e/:token` insertado en `peticion` (ASCII limpio ≤ 480 chars)** que renderiza por SSR foto anonimizada, mapa OSM, botón de ruta, severidad y apoyos. | Moderniza la operación de campo hoy mismo **sin modificar el WSDL ni la base de datos de SIAC**. |
| 9 | **EXIF GPS previo + Modo Prueba Jurado** | Limpiar EXIF antes de leer el GPS pierde la ubicación de fotos de galería; rechazar pantallas bloquea al juez en oficina. | **Extracción on-device de GPS EXIF antes de purgar metadatos**, bandera auditada `posible_captura_pantalla` sin falso rechazo el 14-dic y **Galería de Prueba Guiada** (`PRUEBA TECNICA - NO ATENDER`). | Garantiza una evaluación fluida el 14 de diciembre tanto en calle como frente al monitor de un evaluador. |
| 10 | **Multiplataforma real `$0` (iOS + Android)** | Librerías nativas que rompen Expo Go y bloquean iOS si el equipo estudiantil no paga USD $99 con tarjeta. | **Arquitectura 100 % compatible con Expo Go** (apertura instantánea con QR en cualquier iPhone) + gestión institucional TestFlight + **APK nativo Android** en EAS Build Free. | Cumplimiento total del requisito obligatorio iOS + Android (`Bases.md` §3) bajo presupuesto `$0`. |
| 11 | **Outbox *offline-first* idempotente** | Si falla la señal en colonias periféricas o comunidades rurales de Celaya, el ciudadano pierde su captura. | **Cola transaccional en `expo-sqlite` con `clientId` UUIDv7** que sincroniza en segundo plano al volver la red y garantiza un solo registro en SIAC. | Resiliencia real en zonas con cobertura intermitente sin riesgo de duplicar folios. |
| 12 | **Seguimiento vivo con SLA limpio** | El ciudadano debe guardar un número de folio y llamar por teléfono para saber si fue atendido. | **Línea de tiempo de 5 hitos (`RECIBIDO → EN_PROCESO → RESUELTO / NO_PROCEDE`)**, SLA limpio del catálogo (ej. `109/3` = 1 día, `109/15` = 5 días) y Push cada 10 min. | Visibilidad transparente que cierra el ciclo de confianza entre vecino y gobierno municipal. |
| 13 | **Privacidad por diseño y anti-abuso** | Fotos con rostros, placas, EXIF y datos personales viajando a APIs gratuitas y endpoints expuestos a bots. | **Cero PII hacia modelos de IA**, difuminado de rostros y placas antes de guardar en Supabase Storage, `installToken` HMAC anónimo, *rate limit* y caché `SHA-256`. | Protege la identidad ciudadana (LGPDPPSO) y blinda las cuotas gratuitas durante los días críticos del jurado. |
| 14 | **Ingeniería hexagonal y SOAP `.NET` exacto** | Armar cadenas XML a mano desde la UI o perder campos porque `.NET ASMX` descarta nodos fuera de orden. | **Contratos compartidos Zod v4**, serializador SOAP con orden XSD estricto (H17), `MockGateway` determinista y panel `/demo` protegido por `DEMO_ADMIN_PIN`. | Código mantenible, auditable con pruebas de contrato en CI y demostrable bajo cualquier contingencia de red. |

---

## 4. Arquitectura del sistema — 100 % $0 sin tarjeta

### 4.1 Diagrama de arquitectura y secuencia transaccional

El diseño v3 resuelve simultáneamente dos cuellos de botella clásicos en arquitecturas serverless: (1) ejecuta en paralelo la resolución geoespacial, la anonimización/subida de evidencia y la cascada de IA mediante `Promise.all` (ahorrando ~1.2 s en el percentil 95), y (2) reemplaza los temporizadores volátiles en memoria por una **máquina de estados transaccional en PostgreSQL** que coordina sin condiciones de carrera al cliente móvil, al botón `"Corregir"` y al *Cron Sweeper*.

```mermaid
flowchart LR
  subgraph APP["App Movil Expo (iOS Expo Go o TestFlight + Android APK)"]
    CAP["Camara / Galeria (extrae GPS EXIF) / Audio m4a"] --> CLEAN["Resize 1024px + Purga EXIF"]
    CLEAN --> OUTBOX[("Outbox SQLite + clientId UUIDv7")]
    OUTBOX --> WKR["Sync + Commit Worker"]
    CARD["Tarjeta 4s (Auto-commit / Corregir / Modo Accesible sin Timer)"]
    VIEWS["Mis Reportes + Mapa MapLibre WebView + Timeline + Galeria Jurado"]
  end

  subgraph BFF["BFF Hono en Cloudflare Workers Free (HTTPS + Cron cada 10m + Espejo Render)"]
    SEC["InstallToken HMAC + RateLimit + Cache SHA-256"]
    subgraph PAR["Ejecucion Paralela (Promise.all)"]
      GEO["GeoResolver 3 Capas (Geofence 11007 + PostGIS Poligonos + Photon)"]
      PRIV["Blur Rostros y Placas + Supabase Storage CDN"]
      AIC["Consenso IA $0 (Rules + Gemini Flash + Calibrator + Groq + Pixtral)"]
    end
    DEDUP["Deduplicacion Espaciotemporal por Categoria (PostGIS)"]
    FSM[("Postgres FSM (PENDING_COMMIT a RECIBIDO)")]
    SWEEP["Cron Sweeper (Commits Huerfanos + Poller Estatus SIAC)"]
    SSR["Ficha Operador SSR (GET /e/:token)"]
  end

  subgraph GW["Adapter MunicipalGateway"]
    SOAP["SiacSoapGateway (Orden XSD .NET ASMX Estricto)"]
    MOCK["MockGateway (Fixtures Reales SIAC)"]
  end
  SIAC[("SIAC SOAP http://td.celaya.biz:9095")]

  WKR -->|"1. POST /v1/reports"| SEC
  SEC --> PAR
  PAR --> DEDUP
  DEDUP --> FSM
  FSM -->|"Borrador ruteado + ventana 4s"| CARD
  CARD -->|"2a. t=4s POST /v1/reports/:id/commit"| FSM
  CARD -.->|"2b. Toca Corregir POST /v1/reports/:id/hold"| FSM
  SWEEP -->|"Respaldo t>5s + Poll cada 10m"| FSM
  FSM -->|"Lock atomico unico COMMITTING"| GW
  SOAP --> SIAC
  SSR --> FSM
  VIEWS --> SEC
```

**Secuencia transaccional de extremo a extremo (paralelización + ventana de 4 s libre de *race conditions*):**

```mermaid
sequenceDiagram
  autonumber
  participant APP as "App Movil Expo"
  participant BFF as "BFF Hono Workers"
  participant PAR as "Geo + BlurStorage + IA ($0)"
  participant DB as "Supabase Postgres FSM"
  participant SWP as "Cron Sweeper (cada 10m)"
  participant SIAC as "SIAC SOAP (puerto 9095)"

  APP->>APP: Lee GPS EXIF (si es galeria), redimensiona a 1024px y elimina EXIF
  APP->>BFF: POST /v1/reports (Idempotency-Key clientId + X-Install-Token)
  BFF->>DB: Verifica HMAC, rate-limit, idempotencia y ai_cache_sha256
  par Ejecucion paralela Promise.all (~1.5 a 2.8 s)
    BFF->>PAR: GeoResolver (Geofence 11007 + ST_Contains + Photon cache)
  and
    BFF->>PAR: Cascada IA $0 (Gemini Flash + calibrator.ts + Groq Whisper/Vision)
  and
    BFF->>PAR: Difumina rostros/placas y sube JPEG limpio a Supabase Storage
  end
  PAR-->>BFF: Devuelve place, veredicto calibrado, routing validado y evidenceUrl
  BFF->>DB: Busca duplicado por categoria y si no existe inserta PENDING_COMMIT
  BFF-->>APP: 201 (reportId, estado=PENDING_COMMIT, routing, place, ventana=4000ms)

  alt Camino autonomo manos libres (t = 4 s, cero toques adicionales)
    APP->>BFF: POST /v1/reports/id/commit
    BFF->>DB: UPDATE reports SET estado=COMMITTING WHERE id=$1 AND estado=PENDING_COMMIT RETURNING *
    BFF->>SIAC: RegistraReporteSIAC (11 nodos en orden XSD exacto + peticion ASCII max 480 chars)
    SIAC-->>BFF: Column1 = folio (ej. 49412)
    BFF->>DB: UPDATE reports SET estado=RECIBIDO, folio=49412
    BFF-->>APP: 200 (estado=RECIBIDO, folio=49412)
  else Ciudadano toca Corregir antes de 4 s
    APP->>BFF: POST /v1/reports/id/hold
    BFF->>DB: UPDATE reports SET estado=HALTED_FOR_CORRECTION WHERE id=$1 AND estado=PENDING_COMMIT
    APP->>BFF: POST /v1/reports/id/correction (categoria, subtipo)
    BFF->>DB: Guarda etiqueta en corrections, pasa a CORRECTED_READY y adquiere lock COMMITTING
    BFF->>SIAC: RegistraReporteSIAC (con claveServicio corregida)
    SIAC-->>BFF: Column1 = folio
    BFF->>DB: UPDATE reports SET estado=RECIBIDO, folio=49412
    BFF-->>APP: 200 (estado=RECIBIDO, folio=49412)
  else App cerrada o perdida de red tras recibir PENDING_COMMIT
    SWP->>DB: Reclama huerfanos PENDING_COMMIT con commit_after vencido a COMMITTING
    SWP->>SIAC: RegistraReporteSIAC (unico intento garantizado)
    SIAC-->>SWP: Column1 = folio
    SWP->>DB: UPDATE reports SET estado=RECIBIDO, folio=49412 y envia Expo Push al dispositivo
  end
```

### 4.2 Stack tecnológico verificado: 100 % $0 sin tarjeta y 100 % compatible con Expo Go

En la transición de v2 a v3 se auditaron y eliminaron todas las dependencias que introducían **cobros ocultos, requisito de tarjeta bancaria o incompatibilidad binaria con Expo Go** (como `@infinitered/react-native-mlkit-face-detection`, `expo-speech-recognition`, `react-native-mmkv`, `react-native-maps` con facturación obligatoria en Google Cloud, Vercel Cron de 10 min que exige plan Pro de USD $20/mes, Cloudflare R2 que solicita tarjeta al activarse, y APIs pagadas como Claude o Jev 1.13).

| Capa | Tecnología elegida en v3 (`$0` sin tarjeta) | Trampa evitada respecto a enfoques comunes | Justificación técnica y operativa |
|---|---|---|---|
| **Monorepo y Calidad** | **pnpm workspaces + Turborepo**, TypeScript `strict` (`noUncheckedIndexedAccess`), **Biome** | Configuración fragmentada entre móvil y backend | Contratos compartidos de punta a punta y linter/formatter unificado ultrarrápido. |
| **Runtime Móvil (iOS / Android)** | **Expo SDK (última estable) + `expo-router`**, 100 % dentro del conjunto nativo de **Expo Go** | Módulos nativos custom que rompen Expo Go y exigen pagar USD $99 en Apple | Permite abrir la app nativa en cualquier iPhone con **Expo Go (`eas update`)**, compilar **APK standalone gratis** en EAS Build y publicar en TestFlight vía cuenta institucional. |
| **Cámara, Galería y EXIF** | `expo-camera`, `expo-image-picker` (`exif: true`), `expo-image-manipulator`, `expo-image` | Purgar EXIF antes de extraer las coordenadas de fotos de galería | Extrae latitud/longitud EXIF en dispositivo *antes* de redimensionar a `1024 px` (`q=0.72`, `~90–140 KB`), eliminando todo metadato sensible en el JPEG resultante. |
| **Voz (`es-MX`)** | **`expo-audio`** (grabación `.m4a` AAC ≤ 15 s, ~80 KB) → **Groq Whisper (`whisper-large-v3-turbo` gratis)** + dictado nativo del teclado *offline* | `expo-speech-recognition` (requiere *development build* nativo y rompe Expo Go) | Funciona idéntico en iOS Expo Go y Android APK, transcribe español mexicano con ruido urbano en `< 400 ms` y cuesta USD $0 sin tarjeta. |
| **Ubicación** | `expo-location` + validador local de polígono municipal (`11007` Celaya) | Enviar coordenadas fuera de Celaya al catálogo local de colonias | Primer fix GPS en `< 1.5 s` con soporte amigable para pruebas de escritorio fuera del municipio. |
| **Estado, Caché y Outbox Offline** | **`expo-sqlite`** (tablas relacionales para Outbox + **`expo-sqlite/kv-store`** para persistir **TanStack Query v5**), **Zustand**, `expo-secure-store`, `@react-native-community/netinfo` | `react-native-mmkv` (incompatible con Expo Go en varias revisiones nativas) | Persistencia transaccional SQLite oficial incluida en Expo Go; guarda cola *offline* e identidad anónima firmada sin fricción nativa. |
| **Mapas y Colonias** | **`react-native-webview` + MapLibre GL JS + teselas vectoriales OpenFreeMap / OSM** | `react-native-maps` en Android (exige Google Maps API Key con tarjeta en GCP; sin ella muestra mapa gris) | Renderizado vectorial fluido a 60 fps, dibuja polígonos de colonias y pines agrupados con **cero API keys y cero tarjetas**. |
| **UI y Accesibilidad** | **NativeWind**, `react-native-reanimated`, `expo-haptics`, `AccessibilityInfo` | Temporizadores inaccesibles para usuarios con discapacidad visual | Cumple WCAG 2.2 AA: objetivos ≥ 48×48 dp, alto contraste y desactivación automática de la cuenta regresiva de 4 s con VoiceOver/TalkBack. |
| **BFF, HTTPS y Cron** | **Hono** sobre **Cloudflare Workers Free** (100 000 req/día, `0 ms` cold start, **Cron `*/10 * * * *` gratis**, salida HTTP a `:9095`) + espejo **Render Free** (calentado del 13 al 15-dic con **cron-job.org** gratis) + contingencia `cloudflared tunnel` | Vercel Hobby (limita Cron a 1 vez al día; cada 10 min exige Pro USD $20) o bloqueo de puertos no estándar | Costo `$0` sin tarjeta, latencia global mínima, Cron nativo cada 10 min para el *Sweeper/Poller* y portabilidad instantánea de Hono entre Workers y Node 22. |
| **Base de Datos y Evidencia CDN** | **Supabase Free (sin tarjeta):** PostgreSQL 16 + **`PostGIS`** + **`pg_trgm`** + **Supabase Storage (1 GB con CDN público)** + **Drizzle ORM** | Cloudflare R2 o AWS S3 (ambos exigen registrar tarjeta de crédito para habilitar el bucket) | Unifica en una sola cuenta gratuita sin tarjeta la base transaccional, el motor geoespacial PostGIS y el CDN público para las evidencias fotográficas. |
| **Privacidad Visual (Blur)** | **Difuminado *server-side* (WASM / Canvas en BFF)** guiado por cajas normalizadas de rostros/placas antes de persistir en Supabase Storage | `@infinitered/react-native-mlkit-face-detection` (rompe Expo Go y pesa ~18 MB extra) | Ninguna foto pública queda almacenada con rostros o placas legibles y la app móvil permanece ligera y 100 % compatible con Expo Go. |
| **Geocodificación Inversa** | **Pipeline de 3 capas `$0`:** `PostGIS` polígonos INEGI/SEPOMEX Celaya → **Photon (Komoot) / Nominatim OSM** cacheado por `geohash-7` → `COLONIA_CANONICAL_OVERRIDES` | Google Geocoding API (exige cuenta de facturación con tarjeta en Google Cloud) | El ~90 % de coordenadas urbanas se resuelve en `0 ms` dentro de PostGIS; el resto usa datos abiertos OSM cacheados respetando políticas de uso. |
| **Pool de IA Multimodal `$0`** | **Google AI Studio (Gemini Flash Free)** + **Groq Free (Llama Vision + Whisper)** + **Mistral Experiment Free (Pixtral)** + **OpenRouter `:free`** + `rules.ts` + `calibrator.ts` | Claude Opus/Haiku, DeepSeek oficial o Jev 1.13 (todos requieren saldo prepagado o tarjeta) | Más de **2 500 clasificaciones/día gratuitas sin tarjeta**, con JSON Schema estricto en Etapa 1 y diversidad real de arquitecturas. |
| **Integración SOAP y Pruebas** | `fetch` + **`fast-xml-parser`** (`parseTagValue: false`) + `escapeXml` · **Vitest**, **MSW**, **Maestro** y **Sentry Free** | Parseo numérico implícito que corrompe cadenas JSON dentro de XML `.NET ASMX` | Control total sobre el orden XSD de los 11 nodos de `RegistraReporteSIAC`, observabilidad sin PII y pruebas de contrato automatizadas. |

### 4.3 Estructura del monorepo

```text
InnovaCelaya/
├── Contexto/                             # Bases.md y Manual_SIAC_API.pdf (solo lectura, intactos)
├── PLAN_IMPLEMENTACION.md                # Documento maestro de arquitectura v3
├── fixtures/siac/                        # Snapshots reales verificados (29-nov-2026)
├── apps/
│   ├── mobile/                           # App Expo (100 % compatible con Expo Go + EAS APK/IPA)
│   │   ├── app/(tabs)/index.tsx          # Captura Zero-Typing: camara, galeria EXIF, nota de voz
│   │   ├── app/(tabs)/mis-reportes.tsx   # Lista + mapa WebView MapLibre + filtros de estatus
│   │   ├── app/reporte/enviado.tsx       # Tarjeta 4s (Enviar ahora / Corregir / accesible sin timer)
│   │   ├── app/reporte/[id].tsx          # Linea de tiempo de 5 pasos + SLA + observaciones SIAC
│   │   ├── app/modo-jurado.tsx           # Galeria de Prueba Guiada (casos reales de Celaya)
│   │   ├── app/onboarding.tsx            # Permisos claros + aviso de privacidad + installToken
│   │   ├── src/features/{capture,outbox,tracking,map,accessibility}/
│   │   └── eas.json                      # preview (APK Android) · production (OTA + TestFlight)
│   └── api/                              # BFF Hono (Cloudflare Workers Free + adaptador Node Render)
│       ├── src/routes/{reports,catalog,evidence,installs,demo,health}.ts
│       ├── src/middleware/{security,rate-limit,admin-pin}.ts
│       ├── src/services/{orchestrator,duplicates,privacy-blur,sweeper,poller,push}.ts
│       └── src/db/{schema.ts,queries.ts,migrations/}
├── packages/
│   ├── contracts/                        # Esquemas Zod v4 compartidos (API, FSM, IA, SIAC)
│   ├── siac-gateway/                     # MunicipalGateway: soap.ts (orden XSD), mock.ts, errors.ts
│   ├── geo/                              # Geofence 11007, poligonos PostGIS, Photon/Nominatim, overrides
│   │   └── src/{geofence.ts,polygons.ts,reverse-geocode.ts,colonia-overrides.ts}
│   └── ai/                               # Consenso multimodal $0, calibracion y suite cientifica
│       ├── src/providers/{gemini.ts,groq-vision.ts,groq-whisper.ts,pixtral.ts,openrouter-free.ts,rules.ts}
│       ├── src/{cascade.ts,calibrator.ts,prompt.ts,routing-map.ts,denylist.ts}
│       └── evals/{dataset/,labels.csv,fit-calibrator.ts,run-bakeoff.ts,leaderboard.md}
└── .github/workflows/ci.yml              # Typecheck, contract tests SIAC, denylist check, gitleaks
```

### 4.4 Patrones clave de código (Gateway SOAP, AIProvider + Calibrador y Seguridad Anti-Abuso)

#### 1. Adapter Municipal (`packages/siac-gateway`) con protección `.NET ASMX` e idempotencia

- **Intercambiabilidad limpia:** la interfaz `MunicipalGateway` expone `getAreas()`, `getServiciosPorArea(claveArea)`, `getColonias()`, `registraReporte(payload)` y `consultaEstatus(folio)`. Se conmuta entre `SiacSoapGateway` y `MockGateway` con `MUNICIPAL_GATEWAY=siac|mock`.
- **Orden XSD estricto y sanitización XML (hallazgo H17):** `.NET ASMX` (`XmlSerializer` sobre `<s:sequence>`) ignora silenciosamente cualquier etiqueta fuera de secuencia. El constructor XML emite **exactamente en este orden** los 11 hijos de `<RegistraReporteSIAC xmlns="http://siacApp.gob/">`:
  `claveServicio` → `claveColonia` → `calle` → `numero` → `entrecalle1` → `entrecalle2` → `peticion` → `nombreSolicitante` → `domicilioSolicitante` → `telefono` → `mail`.
  Cada valor pasa por `escapeXml()` y `peticion` se normaliza a ASCII/Latin-1 seguro (`|` y `-` en lugar de puntos medios `·` o emojis, truncado limpio a `≤ 480` caracteres).
- **Doble guarda de seguridad antes del envío SOAP:** el gateway lanza `BlockedServiceError` si `DENYLIST_SERVICE_IDS.has(Number(claveServicio))` (`{37, 39, 40, 59, 80}`), si `EXCLUDED_AREA_IDS.has(Number(claveArea))` (`{19, 82, 123}`) o si `Number(claveColonia) === 1`.
- **Reconciliación ante operación no idempotente:** como `RegistraReporteSIAC` no recibe llave de idempotencia del lado municipal, el BFF garantiza **a lo sumo una invocación** adquiriendo primero el bloqueo atómico `estado = 'COMMITTING'` en Postgres (§5.2). Si la conexión HTTP hacia `:9095` sufre un *timeout* (`AbortSignal.timeout(8000)`) después de haber transmitido el cuerpo SOAP, el estado no vuelve a `PENDING_COMMIT`, sino que pasa a **`NEEDS_RECONCILIATION`** para evitar duplicar folios en SIAC por reintento ciego.

#### 2. Contrato `AIProvider` y Calibrador Logístico (`packages/ai/src/calibrator.ts`)

```ts
export type ModelFamily = "google" | "meta-groq" | "mistral" | "openrouter-open" | "self-hosted" | "rules";

export interface AIProvider {
  readonly id: string;                 // ej. "gemini:gemini-2.5-flash-free", "groq:llama-4-scout-17b-16e-instruct"
  readonly family: ModelFamily;        // garantiza diversidad real entre Etapa 1 y Etapa 2
  readonly supportsJsonSchema: boolean;
  readonly costPerCallUsd: number;     // 0 en todo el pool principal v3 (AI_STRATEGY=free_ensemble)
  classify(input: BlindClassifyInput, opts: { signal: AbortSignal }): Promise<ProviderVerdict>;
}

// Etapa 2 recibe exactamente este mismo BlindClassifyInput: JAMAS recibe la prediccion de Etapa 1
export interface BlindClassifyInput {
  imageBytes?: Uint8Array;
  mimeType?: "image/jpeg";
  transcript?: string;                 // texto del ciudadano o salida de Groq Whisper
  inputMode: "PHOTO_ONLY" | "TEXT_ONLY" | "AUDIO_ONLY" | "PHOTO_AND_TEXT";
  candidateSubtipos?: readonly string[]; // solo en Etapa 3 (desempate contrastivo cerrado a top-2)
}

export interface CalibratorWeights {
  intercept: number;     // beta_0
  top1Conf: number;      // beta_1 * c_1 (confianza de Etapa 1)
  marginTop2: number;    // beta_2 * (c_1 - c_2)
  rulesMatch: number;    // beta_3 * I[rules == vlm]
  rulesClash: number;    // -beta_4 * I[rules != null && rules != vlm]
  visualClarity: number; // beta_5 * q_visual
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));

export function calibrateConfidence(
  features: { c1: number; c2: number; rulesMatch: boolean; rulesClash: boolean; visualClarity: number },
  w: CalibratorWeights,
): number {
  const logit =
    w.intercept +
    w.top1Conf * features.c1 +
    w.marginTop2 * Math.max(0, features.c1 - features.c2) +
    (features.rulesMatch ? w.rulesMatch : 0) -
    (features.rulesClash ? w.rulesClash : 0) +
    w.visualClarity * features.visualClarity;
  return Number(sigmoid(logit).toFixed(4));
}
```

#### 3. Seguridad, Privacidad y Defensa Anti-Abuso (`apps/api/src/middleware/security.ts`)

1. **Identidad de instalación anónima (`installToken` HMAC):** sin obligar al ciudadano a registrarse ni entregar correo/teléfono, en el primer arranque la app llama a `POST /v1/installs` y guarda en `expo-secure-store` un `installToken = installId.issuedAt.HMAC_SHA256(secret)`. Toda petición mutante exige `X-Install-Token` válido.
2. **Limitación de tasa (*Rate Limiting*) en dos niveles:** ventana deslizante por `installId` (`≤ 5` reportes cada 10 min, `≤ 25`/día) y por IP en Cloudflare Workers, evitando que scripts externos consuman las cuotas gratuitas de IA o inunden el SIAC de pruebas. El **Modo Prueba Jurado** eleva el umbral mediante un código de evaluación dedicado.
3. **Caché criptográfica de inferencia (`ai_cache_sha256`):** antes de invocar cualquier VLM, el BFF calcula `SHA-256(imageBytes + "::" + normalizedTranscript + "::" + inputMode)`. Si existe entrada vigente (TTL 24 h) en Postgres, reutiliza el veredicto validado en `< 15 ms` con consumo **cero** de APIs externas.
4. **Blindaje administrativo (`DEMO_ADMIN_PIN`):** los endpoints de `/v1/demo/*` (inspección del *circuit breaker*, cambio manual de estrategia `AI_STRATEGY`, simulación acelerada de estatus para el video y limpieza de caché) requieren cabecera `X-Demo-Pin` comparada con `timingSafeEqual` frente al secreto `DEMO_ADMIN_PIN`.

### 4.5 Estrategia de IA Multimodal 100 % $0 sin Tarjeta

#### 4.5.1 Candidatos evaluados y roles en el ecosistema `$0` (verificados al 29-nov-2026)

| Proveedor / Modelo | Familia / Licencia | Acceso `$0` sin tarjeta | Cuota gratuita estimada | Fortalezas y consideraciones | Rol asignado en v3 |
|---|---|---|---|---|---|
| **Google AI Studio — Gemini 2.5 Flash / 2.0 Flash** | Google (propietario) | **Sí** (cuenta Google estándar en AI Studio, sin tarjeta) | ~15 RPM · **~1 500 RPD** por proyecto | Soporta **`responseSchema` estricto** (JSON garantizado), excelente visión nocturna/urbana y detección de cajas `[ymin,xmin,ymax,xmax]`. *Nota:* el nivel gratuito permite revisión de prompts por Google → **jamás se envía PII ni GPS exacto**. | **Etapa 1 Primaria** (inventario objetivo + clasificación + cajas para blur de rostros/placas + resumen técnico). |
| **Groq Cloud — Llama Vision (`llama-4-scout-17b-16e-instruct`)** | Meta / inferencia LPU Groq | **Sí** (registro gratuito en Groq Cloud sin tarjeta) | ~30 RPM · **~1 000+ RPD** | Inferencia visual ultrarrápida (`~250–450 ms`), arquitectura completamente independiente de Google. | **Etapa 2 Árbitro Visual Ciego** cuando $p_{\text{cal}} < \tau$ o hay choque con `rules.ts`, y *failover* inmediato ante `429` de Etapa 1. |
| **Groq Cloud — Whisper (`whisper-large-v3-turbo`)** | OpenAI / pesos abiertos MIT en Groq | **Sí** (mismo nivel gratuito Groq sin tarjeta) | ~20 RPM · **~2 000+ clips/día** (≤ 15 s) | Transcripción `es-MX` muy superior ante ruido de tráfico y modismos locales en `< 400 ms`; evita módulos STT nativos que rompen Expo Go. | **Motor STT oficial** para los modos `AUDIO_ONLY` y `PHOTO_AND_TEXT`. |
| **Mistral La Plateforme — Pixtral (`pixtral-12b-2409` / Pixtral Large)** | Mistral AI (Apache 2.0 en 12B) | **Sí** (plan gratuito *Experiment* con verificación SMS, sin tarjeta) | Cuota abierta de experimentación (~1 RPS) | Multimodal nativo europeo con soporte `json_object`; el modelo 12B es además **100 % abierto (Apache 2.0)**. | **Etapa 3 Juez de Desempate Contrastivo** (sobre top-2 subtipos SIAC) y candidato directo para autoalojamiento municipal. |
| **OpenRouter `:free` (`xiaomi/mimo-v2.6-flash:free`, `nvidia/nemotron-3-nano-30b-a3b:free`)** | Xiaomi (MIT) / NVIDIA (abierto) | **Sí** (cuenta gratuita sin recarga de USD $10) | ~20 RPM · **50 RPD** sin créditos comprados | API unificada compatible con OpenAI; `MiMo-V2.6-Flash` tiene licencia MIT abierta. Cuota diaria baja si no se ingresa tarjeta. | **Reserva de emergencia (Nivel 4)** y banco de pruebas en el *bake-off* para validar la ruta de pesos abiertos. |
| **Motor Determinista (`packages/ai/src/providers/rules.ts`)** | Léxico / Regex propio (MIT) | **Sí** (local/servidor, ilimitado) | Infinita (`< 2 ms`, 0 red) | Diccionario curado para Celaya (`bache`, `socavón`, `lámpara`, `circuito`, `enjambre`, `camión de la basura`, `jumapa`, `fuga`). No analiza píxeles. | **Etapa 0 (*Prior* léxico + desvío inmediato JUMAPA/911)** y red de seguridad total si cayera internet externo. |
| **Ruta Producción Municipal (`MiMo-V2.6-Flash` / `Pixtral 12B` / `Qwen2.5-VL-7B`)** | Pesos abiertos (MIT / Apache 2.0) | **Autoalojado `$0` API** (vLLM / Ollama en servidor del Municipio) | Ilimitada según GPU municipal (ej. 1× L40S / RTX 4090) | Misma interfaz `openai-compat.ts`; **ninguna imagen sale del Ayuntamiento de Celaya**. | **Nivel 2 (Soberanía de Datos Municipal)** documentado y probado a nivel de contrato para adopción gubernamental. |

> [!NOTE]
> **Transparencia sobre modelos descartados del flujo obligatorio en v3:** **Jev 1.13** (`typesafe/jev-1.13`), **Claude Opus/Haiku 5.5** y **DeepSeek API oficial** exigen saldo prepagado con tarjeta bancaria, mientras que la promoción gratuita de **Tencent Hy4 Flash** expira el **30 de noviembre de 2026** (día 2 del sprint). Por ello quedan excluidos del camino crítico del hackathon, preservando el cumplimiento 100 % `$0 sin tarjeta`.

#### 4.5.2 Eliminación del sesgo de confirmación y calibración explícita (`calibrator.ts`)

Un defecto metodológico frecuente en cascadas multimodales (presente en la v2) consiste en pasarle a la Etapa 2 el resumen textual redactado por la Etapa 1. En un reporte `PHOTO_ONLY`, si el primer VLM confunde la sombra de un árbol con un `BACHE`, su texto dirá *"bache profundo en asfalto"* y el segundo modelo confirmará con `p > 0.95` esa descripción equivocada (**sesgo de confirmación inducido**). La v3 lo corrige mediante cuatro reglas de diseño:

1. **Separación entre percepción e inferencia en Etapa 1:** el esquema JSON de Gemini Flash exige generar primero `observacion_objetiva` (superficie vial, condición lumínica, objetos físicos presentes, afectación peatonal/vehicular y si el problema está en vía pública o interior de predio privado) antes de elegir `categoria`, `subtipo`, `confianza` ($c_1$) y la segunda mejor hipótesis `alternativas[0].confianza` ($c_2$). Si $p_{\text{cal}} \ge \tau$ y no hay choque léxico, avanza directo como `decision: "AUTO_SEND"` (`decididoPor: "CALIBRATED_PRIMARY"`).
2. **Calibración logística supervisada (`calibrator.ts`):** dado que la confianza verbalizada $c_1$ de los VLM suele estar sobreconfiada en el rango `0.85–0.99`, `calibrator.ts` proyecta las señales observables a una probabilidad empírica calibrada:
   $$p_{\text{cal}} = \sigma\!\Big(\beta_0 + \beta_1 \cdot c_1 + \beta_2 \cdot (c_1 - c_2) + \beta_3 \cdot \mathbb{I}[\text{rules\_match}] - \beta_4 \cdot \mathbb{I}[\text{rules\_clash}] + \beta_5 \cdot q_{\text{visual}}\Big)$$
   Los parámetros $(\beta_0 \dots \beta_5)$ se ajustan mediante regresión logística regularizada (Platt Scaling multivariable) sobre los aciertos reales de Etapa 1 en la partición `dev` del *bake-off*.
3. **Independencia condicional estricta en Etapa 2 (Árbitro Ciego):** cuando $p_{\text{cal}} < \tau$ (umbral inicial $\tau = 0.82$, optimizado sobre la curva precisión-autonomía en `dev`) o cuando `rules.ts` contradice la categoría visual, se invoca **Groq Vision Free** pasándole **exclusivamente los bytes originales del JPEG (`1024 px`) y la transcripción literal del ciudadano**, ocultando por completo la salida de Etapa 1.
4. **Fusión multi-familia y desempate contrastivo cerrado (Etapa 3):**
   - **Acuerdo entre familias distintas (`google` == `meta-groq`):** la probabilidad conjunta independiente sube por encima del umbral (`pCalibrated >= 0.90`) y el reporte avanza como `decision: "AUTO_SEND_CONSENSUS"` (`decididoPor: "MULTI_FAMILY_CONSENSUS"`).
   - **Desacuerdo (`subtipo_1 != subtipo_2`):** **Mistral Pixtral Free** actúa como juez de Etapa 3 recibiendo la foto cruda y un prompt contrastivo restringido **únicamente a las 2 definiciones oficiales del catálogo SIAC en disputa** (por ejemplo, distinguir `109/15 Lampara apagada` frente a `109/3 Circuito Apagado — Más de 3 lámparas consecutivas`, o `106/60 Artículos varios` frente a `106/61 Barrido manual`). Gana la mayoría 2 de 3 como `decision: "AUTO_SEND_ARBITER"` (`decididoPor: "CONTRASTIVE_ARBITER"`).

#### 4.5.3 Blindaje de cuota para el 14 de diciembre (Día de Evaluación del Jurado)

Para garantizar disponibilidad ininterrumpida cuando los 4 integrantes del jurado instalen y prueben la aplicación el **lunes 14 de diciembre**, se combinan cinco capas de protección a costo `$0`:

1. **Presupuesto diario agregado > 2 500 reportes/día:** la suma de Google AI Studio Free (~1 500 RPD) + Groq Vision Free (~1 000 RPD) + Mistral Experiment Free + OpenRouter `:free` supera en más de **8×** el volumen esperado de pruebas intensivas del jurado (~100–300 envíos).
2. **Redimensionamiento óptimo a `1024 px` (`~90–140 KB`):** reduce en ~40 % los tokens visuales por llamada frente a imágenes de alta resolución, evitando topes de tokens por minuto (TPM) en ráfagas simultáneas.
3. **Caché `SHA-256` en Postgres (`ai_cache_sha256`, TTL 24 h):** si varios jueces prueban los casos precargados de la Galería de Prueba o reintentan la misma imagen, el BFF responde instantáneamente sin gastar cuota de inferencia.
4. **Circuit Breaker compartido en base de datos (`provider_health`):** en lugar de guardar contadores de fallo en la memoria efímera de un Worker aislado, cada respuesta `429` o `5xx` marca `circuit_open_until = now() + interval '90 seconds'` en Supabase Postgres; todas las instancias del BFF saltan de inmediato al siguiente proveedor sano sin hacer esperar al evaluador.
5. **Degradación elegante sin bloqueo:** en el escenario extremo de caída simultánea de todos los proveedores externos, si hay voz o texto `rules.ts` clasifica localmente, y si es `PHOTO_ONLY` sin red externa el sistema habilita limpiamente el selector asistido (`MANUAL_LAST_RESORT`) sin perder jamás el reporte ciudadano.

#### 4.5.4 Protocolo de *Bake-off* Científico (sábado 5 → domingo 6 de diciembre)

- **Construcción del dataset real de Celaya (`120–150` muestras):** recolectado en campo por el equipo durante el Sprint 1 usando la propia app, estratificado con ≥ 15 ejemplos por cada una de las 6 categorías obligatorias `P0` (`Bases.md` §4), casos representativos `P1` (enjambres `105/149`, juegos infantiles `105/52`, transporte `14/63–74`), ≥ 20 entradas negativas/borde (selfies, mascotas vivas, fugas JUMAPA, podas dentro de domicilio particular para probar `DENYLIST_SERVICE_IDS`, y fotos tomadas a pantallas de laptop para validar la regla del 14-dic) a través de los **4 modos de entrada**.
- **Partición estricta `60 % dev` / `40 % test` sin fuga de datos:** el ajuste de prompts, diccionarios de `rules.ts`, pesos $(\beta_0 \dots \beta_5)$ de `calibrator.ts` (`fit-calibrator.ts`) y selección del umbral $\tau$ se realiza **únicamente sobre `dev`**. El subconjunto `test` permanece sellado hasta la corrida oficial del domingo 6 de diciembre.
- **Métricas auditables en `packages/ai/evals/leaderboard.md`:**
  - *Accuracy* de categoría y de `claveServicio` SIAC, y **macro-F1** por anillo (`P0` y `P0+P1`).
  - **Seguridad tarifaria:** 100 % de rechazo de ruteo hacia `DENYLIST_SERVICE_IDS` (`37, 39, 40, 59, 80`).
  - **Calibración probabilística:** **ECE (*Expected Calibration Error*, 10 bins)** y **Brier Score** comparando confianza cruda vs `calibrator.ts`.
  - **Operación autónoma:** **tasa de autonomía** (% de reportes resueltos en `AUTO_SEND` / `AUTO_SEND_CONSENSUS` / `AUTO_SEND_ARBITER` sin corrección humana), latencia `p50` / `p95` y tasa de conmutación por `429`.
- **Criterio objetivo de salida a producción del hackathon:** macro-F1 ≥ `0.90` en `test`, ECE ≤ `0.06`, autonomía ≥ `90 %` y `p95 ≤ 6.0 s`.

---

## 5. Esquemas de datos, máquina de estados transaccional y contratos de API

Todos los contratos residen en `packages/contracts` escritos en **Zod v4**, usando `z.toJSONSchema()` como única fuente de verdad compartida entre la app móvil Expo, el BFF Hono y el esquema estructurado de salida para los modelos de IA.

### 5.1 Contratos de captura, extracción previa de EXIF y salida multimodal de IA

**Regla de oro de privacidad y georreferenciación en dispositivo (pre-extracción EXIF):**
Antes de redimensionar la imagen a `1024 px` máx. (`JPEG q=0.72`, `~90–140 KB`) con `expo-image-manipulator` —operación que elimina todos los metadatos EXIF/GPS del archivo binario—, el cliente móvil lee en memoria local `exif.GPSLatitude`, `exif.GPSLongitude` y `exif.DateTimeOriginal`. Si el usuario (o un juez el 14 de diciembre) adjunta una foto de galería tomada minutos u horas antes en el sitio del incidente, se conserva la coordenada exacta del lugar (`location.source = "PHOTO_EXIF"`) sin subir jamás metadatos crudos del teléfono al servidor ni a proveedores de IA.

**Solicitud de creación y clasificación:** `POST /v1/reports` (`multipart/form-data` con `photo` JPEG limpio opcional, `audio` `.m4a ≤ 15 s` opcional grabado con `expo-audio` para transcripción gratuita en servidor con Groq `whisper-large-v3-turbo`, y `meta` JSON validado con Zod; cabeceras `X-Install-Token` HMAC e `Idempotency-Key` igual a `clientId`). Para el panel `/demo` y `run-bakeoff.ts` existe `POST /v1/reports/classify` sin persistencia en SIAC.

```json
{
  "clientId": "01936f2a-7c1e-7b3a-9f10-4c2d8e5a1b77",
  "inputMode": "PHOTO_AND_TEXT",
  "location": {
    "lat": 20.52281,
    "lng": -100.81427,
    "accuracyM": 11,
    "source": "DEVICE_GPS"
  },
  "transcript": "toda la cuadra tiene más de cuatro lámparas apagadas desde anoche",
  "localPrior": { "categoria": "LUMINARIA", "subtipo": "CIRCUITO_APAGADO", "fuente": "RULES" },
  "capturedAt": "2026-12-08T19:42:10-06:00",
  "accessibilityNoTimer": false,
  "modoPruebaJurado": false,
  "forceNew": false,
  "locale": "es-MX"
}
```

- `inputMode`: `"PHOTO_ONLY" | "TEXT_ONLY" | "AUDIO_ONLY" | "PHOTO_AND_TEXT"`.
- `location.source`: `"DEVICE_GPS" | "PHOTO_EXIF" | "MANUAL_PIN" | "DEMO_FALLBACK"`.
- **Cero PII hacia el BFF por defecto:** cuando el ciudadano activa voluntariamente sus datos de contacto en su perfil cifrado local (`expo-secure-store`), viajan en un bloque efímero en memoria que **nunca se guarda en Postgres ni se envía a la IA**, reenviándose únicamente al XML de `RegistraReporteSIAC`.

**Esquema de salida estructurada de la IA (`ClassificationSchema`, separación observación vs. hipótesis):**
Para eliminar alucinaciones y permitir que `calibrator.ts` evalúe la calidad visual real (§4.5.2), el esquema obliga al modelo generativo a completar **primero** un inventario visual objetivo (`observacion_objetiva`) y **después** la hipótesis taxonómica, donde `confianza` representa el puntaje verbalizado bruto $c_1$ (almacenado como `pRaw` / `p_raw` antes de proyectar `pCalibrated` / `p_calibrated`):

```json
{
  "observacion_objetiva": {
    "entorno_visible": "Vialidad urbana nocturna con hilera de postes metálicos sobre banqueta",
    "objetos_detectados": ["4 postes de alumbrado consecutivos", "luminarias apagadas", "arroyo vehicular oscuro"],
    "condicion_iluminacion": "NOCTURNA_SIN_ALUMBRADO",
    "obstruccion_vial": false,
    "calidad_imagen": "CLARA",
    "posible_captura_pantalla": false
  },
  "es_valido": true,
  "motivo_invalido": null,
  "fuera_de_alcance": null,
  "anillo": "P0",
  "categoria": "LUMINARIA",
  "subtipo": "CIRCUITO_APAGADO",
  "confianza": 0.95,
  "alternativas": [
    { "subtipo": "LAMPARA_APAGADA", "confianza": 0.04 },
    { "subtipo": "VIALIDAD_SIN_LUZ", "confianza": 0.01 }
  ],
  "severidad": 4,
  "urgencia": "ALTA",
  "riesgos": ["TRAMO_VIAL_SIN_VISIBILIDAD", "ZONA_OSCURA_PEATONAL"],
  "resumen_tecnico": "Mas de 3 luminarias consecutivas sin servicio sobre banqueta; cuadra completa sin iluminacion nocturna.",
  "titulo_ciudadano": "Circuito de alumbrado apagado",
  "privacidad": {
    "rostros_detectados": false,
    "placas_detectadas": false,
    "cajas_difuminado": []
  }
}
```

**Enumeraciones canónicas y política de evaluación segura para el jurado (14 de diciembre):**

- `categoria`: `"LUMINARIA" | "BACHE" | "ARBOL" | "BASURA_ESCOMBRO" | "ANIMAL_MUERTO" | "RECOLECCION" | "FAUNA_RIESGO" | "ESPACIO_PUBLICO" | "TRANSPORTE_PUBLICO" | "OTRO"`.
- `motivo_invalido`: `"SIN_INCIDENCIA" | "SELFIE_PERSONA" | "IMAGEN_ININTELIGIBLE" | "CONTENIDO_INAPROPIADO" | "OBJETO_IRRELEVANTE" | null`.
- `fuera_de_alcance`: `"JUMAPA_AGUA" | "EMERGENCIA_911" | "CFE_DOMICILIARIO" | "PREDIO_PRIVADO_CON_COSTO" | "OTRA_DEPENDENCIA" | null`.
- `urgencia`: `"BAJA" | "MEDIA" | "ALTA" | "CRITICA"`.
- **Política anti-bloqueo accidental del jurado (`posible_captura_pantalla`):** durante la evaluación del 14 de diciembre es habitual que un juez pruebe la app fotografiando con el teléfono la pantalla de su computadora mostrando un bache o una luminaria apagada. A diferencia de la v2, **fotografiar un monitor NO invalida el reporte** siempre que en la escena exista una incidencia municipal real: `es_valido` se mantiene en `true` y `observacion_objetiva.posible_captura_pantalla = true` se guarda únicamente como bandera de auditoría en `reports` y `ai_calls`. Solo se rechazan selfies, memes, capturas de chats/interfaces sin incidencia o fotos completamente oscuras/borrosas sin contexto.

**Bloque auditable `ai` devuelto por el BFF (ensamble `$0` sin sesgo de confirmación):**

```json
{
  "strategy": "free_ensemble",
  "decision": "AUTO_SEND",
  "final": {
    "anillo": "P0",
    "categoria": "LUMINARIA",
    "subtipo": "CIRCUITO_APAGADO",
    "pRaw": 0.95,
    "pCalibrated": 0.94,
    "decididoPor": "CALIBRATED_PRIMARY"
  },
  "stages": [
    { "stage": 0, "provider": "rules", "subtipo": "CIRCUITO_APAGADO", "p": 0.70, "ms": 1 },
    { "stage": 1, "provider": "gemini:gemini-2.5-flash-free", "subtipo": "CIRCUITO_APAGADO", "p": 0.95, "ms": 1480 },
    { "stage": 2, "provider": "calibrator:platt-v1", "subtipo": "CIRCUITO_APAGADO", "p": 0.94, "ms": 1 }
  ],
  "escalated": false,
  "cacheHit": false,
  "costUsd": 0
}
```

- `strategy`: `"free_ensemble" | "self_hosted" | "enterprise_optional"`.
- `decision`: `"AUTO_SEND" | "AUTO_SEND_CONSENSUS" | "AUTO_SEND_ARBITER" | "REJECT_INVALID" | "REDIRECT_EXTERNAL" | "MANUAL_LAST_RESORT"`.
- `decididoPor`: `"CALIBRATED_PRIMARY" | "MULTI_FAMILY_CONSENSUS" | "CONTRASTIVE_ARBITER" | "RULES" | "USER_CORRECTION"`.
- **Respaldo léxico determinista (`packages/ai/src/providers/rules.ts`, `< 2 ms`, `$0`):** expresiones regulares curadas sobre texto/transcripción para P0, P1 y exclusiones (`cuadra sin luz|varias l[aá]mparas|circuito` → `CIRCUITO_APAGADO`; `l[aá]mpara|luminaria|foco|poste` → `LUMINARIA`; `bache|hoyo|socav[oó]n|hundimiento` → `BACHE`; `[aá]rbol|rama` → `ARBOL`; `escombro|cascajo|tiradero|basura en (la )?calle` → `BASURA_ESCOMBRO`; `perro muerto|gato muerto|animal muerto|cad[aá]ver` → `ANIMAL_MUERTO`; `no pas[oó] (el )?cami[oó]n|ruta de recolecci[oó]n` → `RECOLECCION`; `enjambre|abejas|panal` → `FAUNA_RIESGO`; `juegos rotos|columpio|resbaladilla|grafiti.*puente|camell[oó]n` → `ESPACIO_PUBLICO`; `cami[oó]n urbano|chofer|sistema sibe|tarifa preferencial` → `TRANSPORTE_PUBLICO`; `fuga de agua|no hay agua|drenaje|jumapa` → `JUMAPA_AGUA`; `adentro de mi casa|mi patio|cotizaci[oó]n` → `PREDIO_PRIVADO_CON_COSTO`).

---

### 5.2 Máquina de estados transaccional para la ventana de 4 s (cero condiciones de carrera en Serverless)

Diferir `RegistraReporteSIAC` con un `setTimeout(..., 4000)` en memoria dentro de una función serverless es inseguro: el runtime puede congelar la CPU al cerrar la respuesta HTTP o atender `/correction` en una instancia distinta, provocando folios perdidos o **folios duplicados** en SIAC. En v3 toda transición entre captura, corrección opcional de 4 s y registro SOAP está gobernada por **bloqueos atómicos Compare-And-Swap (CAS) en Postgres**:

```mermaid
flowchart LR
  NEW["POST /v1/reports"] --> PC["PENDING_COMMIT (ventana 4 s)"]
  PC -->|"t=4s cliente /commit o Cron Sweeper"| CM["COMMITTING (lock CAS unico)"]
  PC -->|"Usuario toca Corregir: POST /hold"| HC["HALTED_FOR_CORRECTION"]
  HC -->|"Elige categoria: POST /correction"| CR["CORRECTED_READY"]
  CR -->|"Transicion inmediata CAS"| CM
  CM -->|"SOAP OK + Column1"| REC["RECIBIDO (folio SIAC)"]
  CM -->|"Area 157 sin servicios (H2)"| PCAN["PENDIENTE_CANALIZACION"]
  CM -->|"Timeout HTTP ambiguo"| NREC["NEEDS_RECONCILIATION"]
```

**Reglas transaccionales SQL que eliminan duplicados y pérdidas:**

1. **Creación del borrador clasificado (`POST /v1/reports`):** ejecuta en paralelo (`Promise.all`) el `GeoResolver`, el difuminado/subida a Supabase Storage y la cascada de IA; verifica duplicados (§5.5) e inserta la fila en `reports` con `estado = 'PENDING_COMMIT'` y `commit_after = now() + interval '5 seconds'` (o `estado = 'HALTED_FOR_CORRECTION'` si `accessibilityNoTimer = true` por lector de pantalla WCAG 2.2 AA).
2. **Adquisición exclusiva del derecho de envío a SIAC (`POST /v1/reports/:id/commit` a los 4 s):**
   ```sql
   UPDATE reports
   SET estado = 'COMMITTING',
       commit_attempts = commit_attempts + 1,
       updated_at = now()
   WHERE id = $1
     AND estado IN ('PENDING_COMMIT', 'CORRECTED_READY')
     AND folio IS NULL
   RETURNING *;
   ```
   **Exactamente un ejecutor** obtiene la fila en `RETURNING *` y llama a `MunicipalGateway.registraReporte(payload)`. Si el cliente, un `ctx.waitUntil` o el Cron Sweeper coinciden en el mismo milisegundo, los demás reciben `0` filas y devuelven de forma idempotente el estado vigente sin invocar a SIAC por segunda vez.
3. **Pausa instantánea si el usuario toca *"Corregir"* antes de 4 s (`POST /v1/reports/:id/hold`):**
   ```sql
   UPDATE reports
   SET estado = 'HALTED_FOR_CORRECTION',
       updated_at = now()
   WHERE id = $1
     AND estado = 'PENDING_COMMIT'
   RETURNING id, estado;
   ```
   Al cambiar el estado fuera de `PENDING_COMMIT`, ningún timer ni *sweeper* puede enviarlo mientras el usuario elige la categoría correcta.
4. **Confirmación de corrección humana (`POST /v1/reports/:id/correction`):** registra la etiqueta `(from_subtipo, to_subtipo)` en `corrections` (retroalimentación para el eval set), recalcula `clave_area`, `clave_servicio` (respetando `DENYLIST_SERVICE_IDS`) y `peticion_ascii`, marca `CORRECTED_READY` y ejecuta en la misma petición el `UPDATE ... SET estado = 'COMMITTING'` hacia SIAC.
5. **Respaldo contra cierre de app o corte de red (`ctx.waitUntil` + Cron Sweeper `*/10 * * * *`):** si el ciudadano guarda el teléfono en el bolsillo o entra a un elevador sin señal justo después de `POST /v1/reports`, el *sweeper* selecciona los huérfanos `WHERE estado = 'PENDING_COMMIT' AND commit_after <= now()` (y borradores en `HALTED_FOR_CORRECTION` abandonados > 5 min sin `accessibilityNoTimer`), adquiere el mismo lock CAS `COMMITTING`, registra en SIAC y dispara una notificación Expo Push con el folio obtenido. Si `RegistraReporteSIAC` sufre un corte de red tras enviar el socket (`TIMEOUT`), pasa a `NEEDS_RECONCILIATION` en lugar de reintentar a ciegas.

**Respuesta inmediata de `POST /v1/reports` (`201 Created`):**

```json
{
  "reportId": "rep_01936f2a7c1e",
  "clientId": "01936f2a-7c1e-7b3a-9f10-4c2d8e5a1b77",
  "estado": "PENDING_COMMIT",
  "correctionWindowMs": 4000,
  "commitAfter": "2026-12-08T19:42:17.200-06:00",
  "ai": { "...": "bloque §5.1" },
  "routing": {
    "status": "ROUTED",
    "anillo": "P0",
    "claveArea": 109,
    "claveServicio": 3,
    "servicio": "Circuito Apagado",
    "dependencia": "DIRECCIÓN GENERAL DE SERVICIOS MUNICIPALES (CELAYA) - ALUMBRADO PÚBLICO",
    "slaDias": 1
  },
  "place": {
    "claveColonia": 2,
    "colonia": "ZONA CENTRO",
    "coloniaFuente": "POSTGIS_POLYGON",
    "calle": "AV. JUAREZ",
    "numero": "214",
    "entrecalle1": "MANUEL DOBLADO",
    "entrecalle2": "CINCO DE MAYO"
  },
  "evidenceUrl": "https://api.celayareporta.mx/e/7k9m2x4p8q1n5v3r8t6w2y",
  "duplicates": []
}
```

**Respuesta de `POST /v1/reports/:id/commit` a los 4 s (`200 OK`):** `{ "reportId": "rep_01936f2a7c1e", "estado": "RECIBIDO", "folio": 49412, "slaDias": 1, "venceEl": "2026-12-09" }` (y para `BACHE` en pruebas: `{ "estado": "PENDIENTE_CANALIZACION", "routingStatus": "ROUTING_PENDING", "folio": null }`).

---

### 5.3 Serialización SOAP estricta (`.NET ASMX`), plantilla ASCII-safe de `peticion` y ficha web SSR `GET /e/:token`

**1. Orden estricto de nodos XSD en `RegistraReporteSIAC` y parseo sin coerción (H17):**
`SiacSoapGateway` construye el cuerpo XML respetando de forma inalterable la secuencia de los 11 parámetros del WSDL de `.NET`, aplicando `escapeXml()` sobre cada valor y extrayendo el nodo `*Result` con `new XMLParser({ ignoreAttributes: true, parseTagValue: false })` antes de invocar `JSON.parse()`:

```xml
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <RegistraReporteSIAC xmlns="http://siacApp.gob/">
      <claveServicio>3</claveServicio>
      <claveColonia>2</claveColonia>
      <calle>AV. JUAREZ</calle>
      <numero>214</numero>
      <entrecalle1>MANUEL DOBLADO</entrecalle1>
      <entrecalle2>CINCO DE MAYO</entrecalle2>
      <peticion>[IA] LUMINARIA/CIRCUITO_APAGADO | SEV 4/5 | URG ALTA | p=0.94 ...</peticion>
      <nombreSolicitante>CIUDADANO APP CELAYA REPORTA</nombreSolicitante>
      <domicilioSolicitante>REPORTE MOVIL GEORREFERENCIADO</domicilioSolicitante>
      <telefono>0000000000</telefono>
      <mail>reportes@celayareporta.mx</mail>
    </RegistraReporteSIAC>
  </soap:Body>
</soap:Envelope>
```

**2. Plantilla `peticion` segura en ASCII/Latin-1 limpio (`≤ 480` caracteres, sin `·`, `—` ni emojis):**
Para evitar *mojibake* en SQL Server y garantizar que el enlace a la evidencia nunca se corte al truncar, el generador normaliza separadores a caracteres ASCII puros (`|`, `-`, `/`), reserva los últimos `125` caracteres para coordenadas, URL y referencia, y recorta solo el cuerpo descriptivo si excede el tope de `480` caracteres:

```text
[IA] LUMINARIA/CIRCUITO_APAGADO | SEV 4/5 | URG ALTA | p=0.94
Mas de 3 luminarias consecutivas sin servicio sobre banqueta; cuadra completa sin iluminacion nocturna.
GPS 20.52281,-100.81427 | Evidencia: https://api.celayareporta.mx/e/7k9m2x4p8q1n5v3r8t6w2y
Ref: 01936f2a | Apoyos: 1
```

- Cuando `SIAC_TEST_PREFIX=true` o `modoPruebaJurado=true`, se antepone automáticamente `PRUEBA TECNICA - NO ATENDER | ` manteniendo el límite total `≤ 480` caracteres.
- Cuando `subtipo === "ANIMAL_EN_VIA"` (`106/62`), se antepone `[ANIMAL MUERTO] ` según H3.

**3. Ficha web SSR para operadores municipales (`GET /e/:token`):**
Como `RegistraReporteSIAC` no admite adjuntos binarios ni latitud/longitud dedicadas (H10), el BFF sirve en `GET /e/:token` una página HTML ligera renderizada en servidor (< 25 KB, `Cache-Control: public, max-age=300`, `X-Robots-Tag: noindex, nofollow`), identificada por un `evidence_token` aleatorio criptográfico de **128 bits en Base64URL (`22` caracteres)**:
- Muestra la **fotografía anonimizada** servida desde Supabase Storage CDN (sin EXIF y con rostros/placas difuminados), el `observacion_objetiva` y resumen técnico de IA, severidad/riesgos, el folio SIAC, conteo de apoyos vecinales, mapa estático/interactivo OSM y un botón directo *"Abrir punto exacto en Google Maps / Navegador"* (`https://www.google.com/maps?q=20.52281,-100.81427`).
- **Cero PII:** no expone en ningún caso nombre, teléfono, correo ni identificador del dispositivo del ciudadano.

---

### 5.4 Tabla maestra de ruteo IA → SIAC (`routing-map.ts`, 100 % verificada contra `fixtures/siac/`)

**Bloqueo explícito en código y CI de servicios con costo, áreas administrativas y colonia nula (H5 y H13):**

```ts
// Servicios CON COSTO particular o citas internas que JAMAS pueden recibir reportes de via publica:
// 37: Recoleccion poda particulares (costo por m3) | 39: Cotizacion poda/tala predio particular (costo por hora)
// 40: Cotizacion limpieza lote baldio particular   | 59: Recoleccion especial comercios/industrias (servicios pagados)
// 80: Citas con Direccion de Turismo
export const DENYLIST_SERVICE_IDS = new Set<number>([37, 39, 40, 59, 80]);

// Areas de talleres/tramites de ventanilla excluidas del ruteo automatico de incidencias urbanas:
// 19: Instituto de la Juventud (53 talleres) | 82: Vivienda (9 licencias obra/anuncios) | 123: Turismo
export const EXCLUDED_AREA_IDS = new Set<number>([19, 82, 123]);

// Placeholder invalido del catalogo de colonias (" SELECCIONE UNA COLONIA"):
export const BLOCKED_COLONIA_IDS = new Set<number>([1]);
```

Un test obligatorio de Vitest en CI carga `fixtures/siac/catalogoServiciosxArea.json` y falla el build si: (a) cualquier entrada de `routing-map.ts` (salvo `157` Baches marcado `ROUTING_PENDING`) no existe exactamente en el snapshot o no coincide con su nombre normalizado, o (b) algún ID de `DENYLIST_SERVICE_IDS` o `EXCLUDED_AREA_IDS` aparece como destino válido.

#### Anillo P0 — Las 6 categorías obligatorias de `Bases.md` §4 (máxima prioridad en dataset y calibración)

| Categoría (`Bases.md` §4) | Subtipo canónico | `claveArea / claveServicio` | Nombre literal en `catalogoServiciosxArea.json` | SLA (`tiempoRespuesta`) |
|---|---|---|---|---|
| **Luminarias fundidas o sin servicio** (`LUMINARIA`) | `CIRCUITO_APAGADO` | `109 / 3` | `Circuito Apagado` *(Más de 3 lámparas consecutivas, H14)* | `1` día |
| | `LAMPARA_APAGADA` | `109 / 15` | `Lampara apagada` | `5` días |
| | `LAMPARA_PRENDE_APAGA` | `109 / 18` | `Lampara prende y apaga` | `5` días |
| | `LAMPARA_ENCENDIDA_DIA` | `109 / 17` | `Lampara encendida` | `2` días |
| | `LAMPARA_POR_CAER` | `109 / 27` | `Lampara por caer` | `2` días |
| | `LAMPARA_SIN_CRISTAL` | `109 / 6` | `Colocación de cristal` *(Lámparas sin cristal)* | `5` días |
| | `POSTE_DANADO` | `109 / 21` | `Poste dañado` *(Poste accidentado / chocado)* | `2` días |
| | `POSTE_LADEADO` | `109 / 11` | `Enderezar ancla` *(Poste ladeado)* | `5` días |
| | `LINEA_COLGADA` | `109 / 31` | `Linea de alumbrado colgada` | `5` días |
| | `VIALIDAD_SIN_LUZ` *(respaldo)* | `109 / 153` | `LUMINARIAS SIN FUNCIONAMIENTO EN CUALQUIER VIALIDAD` | `null` (`""`) |
| **Baches o daños en la cinta asfáltica** (`BACHE`) | `BACHE` · `SOCAVON` · `HUNDIMIENTO_ASFALTO` | `157 / —` *(vacío en pruebas, H2)* | `ROUTING_PENDING` → `estado: PENDIENTE_CANALIZACION` *(en `MockGateway`: `157 / 9001` `[MOCK]`)* | `null` |
| **Árboles caídos o ramas en riesgo** (`ARBOL`) | `ARBOL_CAIDO` | `105 / 50` | `ARBOLES CAIDOS` | `1` día |
| | `ARBOL_EN_RIESGO` | `105 / 42` | `ARBOLES EN PELIGRO DE CAERSE` | `2` días |
| | `RAMAS_VISIBILIDAD` | `105 / 43` | `PODA DE ARBOLES TAPANDO VISIBILIDAD` | `15` días |
| | `RAMAS_EN_VIA` | `105 / 46` | `RECOLECCION DE PODA EN AREAS VERDES COMUNES` | `5` días |
| **Acumulación de basura o escombros** (`BASURA_ESCOMBRO`) | `ESCOMBRO_ARTICULOS` | `106 / 60` | `SERVICIO DE RECOLECCION ESPECIAL (ARTICULOS VARIOS)` | `2` días |
| | `BASURA_EN_VIA` | `106 / 61` | `SERVICIO DE BARRIDO MANUAL` | `1` día |
| | `TIRADERO_BALDIO` | `106 / 57` | `INSPECCION` *(Lotes baldíos, casas habitadas y comercios)* | `5` días |
| **Presencia de animales muertos** (`ANIMAL_MUERTO`) | `ANIMAL_EN_VIA` | `106 / 62` *(supuesto H3)* | `OTROS(Aseo Publico)` *(con prefijo `[ANIMAL MUERTO]`)* | `1` día |
| **Faltas en ruta o recolección de basura** (`RECOLECCION`) | `NO_PASO_RUTA` | `106 / 155` | `REPORTAR NO PASO LA RUTA DE RECOLECCIÓN` | `null` (`""`) |
| | `RECOLECCION_DOMICILIARIA` | `106 / 58` | `RECOLECCION DOMICILIARIA` | `2` días |
| | `QUEJA_PERSONAL_ASEO` | `106 / 156` | `REPORTAR AL PERSONAL DE ASEO PUBLICO` | `null` (`""`) |

#### Anillo P1 — Extensión verificada sobre servicios ciudadanos gratuitos activos en SIAC (`105` y `14`)

| Categoría extendida (Anillo P1) | Subtipo canónico | `claveArea / claveServicio` | Nombre literal en `catalogoServiciosxArea.json` | SLA (`tiempoRespuesta`) |
|---|---|---|---|---|
| **Fauna de riesgo en vía pública** (`FAUNA_RIESGO`) | `ENJAMBRE_ABEJAS` | `105 / 149` | `RETIRO DE ENJAMBRES DE ABEJAS ` *(menor ID de `149–152`, H15)* | `10` días (`"10 DÍ"`) |
| **Parques, camellones y puentes** (`ESPACIO_PUBLICO`) | `JUEGOS_INFANTILES_DANADOS` | `105 / 52` | `MANTENIMIENTO DE JUEGOS` | `5` días |
| | `DESHIERBE_AREA_VERDE` | `105 / 38` | `LIMPIEZA DE AREA VERDE COMUN SOLO DESHIERBE` | `15` días |
| | `CAMELLON_DESCUIDADO` | `105 / 41` | `LIMPIEZA Y MANTENIMIENTO DE CAMELLONES.` | `30` días |
| | `GRAFFITI_PUENTE` | `105 / 48` | `LIMPIEZA DE GRAFFITIS EN PUENTES` | `15` días |
| **Transporte público urbano** (`TRANSPORTE_PUBLICO`, área `14`) | `PARADA_NO_RESPETADA` | `14 / 63` | `NO REALIZA ASCENSO O DESCENSO EN PARADA AUTORIZADA` | `10` días |
| | `MALTRATO_USUARIO` | `14 / 64` | `MALTRATO AL USUARIO` | `10` días |
| | `EXCESO_VELOCIDAD` | `14 / 65` | `EXCESO DE VELOCIDAD` | `10` días |
| | `EXCESO_VELOCIDAD_MANEJO` | `14 / 66` | `EL CONDUCTOR VIENE MANEJANDO MAL` | `10` días |
| | `FALLA_SIBE_TARIFA` *(sistema SIBE)* | `14 / 67` | `NO FUNCIONA SISTEMA SIBE` | `10` días |
| | `COBRO_TARIFA_INCORRECTA` | `14 / 68` | `NO SE COBRA LA TARIFA CORRECTA` | `10` días |
| | `SIN_RECARGAS_SIBE` | `14 / 69` | `NO HAY RECARGAS SIBE` | `10` días |
| | `RECHAZO_PAGO_PREFERENCIAL` | `14 / 70` | `EL CONDUCTOR NO ACEPTA PAGO PREFERENCIAL` | `10` días |
| | `FALTA_CAMBIO_EFECTIVO` | `14 / 71` | `NO PROPORCIONAN CAMBIO (DINERO)` | `10` días |
| | `CONDUCTOR_ACOMPANANTE` | `14 / 72` | `CONDUCTOR TRAE ACOMPAÑANTE` | `10` días |
| | `CONDUCTOR_FUMANDO` | `14 / 73` | `CONDUCTOR VIENE FUMANDO` | `10` días |
| | `CAMBIO_RUTA` | `14 / 74` | `CONDUCTOR CAMBIA LA RUTA` | `10` días |

#### Casos fuera de alcance con redirección limpia (cero envíos erróneos a SIAC)

- **`JUMAPA_AGUA`:** fugas de agua potable, falta de suministro o coladeras/drenaje colapsado → tarjeta directa con botón a `http://ventanillavirtual.jumapacelaya.gob.mx/noagua` (`Manual_SIAC_API.pdf` pág. 2).
- **`EMERGENCIA_911`:** incendio activo, accidente vial con lesionados, transformador explotando o riesgo vital inmediato → botón de llamada directa `tel:911`.
- **`CFE_DOMICILIARIO`:** corte de energía interno en vivienda/comercio sin falla de alumbrado público → orientación a línea `071` de CFE.
- **`PREDIO_PRIVADO_CON_COSTO`:** tala/poda dentro de domicilio particular o limpieza de predio privado → aviso informativo explicando que requiere cotización presencial del propietario en ventanilla municipal, protegiendo al ciudadano de caer en los servicios pagados `37, 39, 40` o `59`.

---

### 5.5 GeoResolver determinista en 3 capas (`$0`) y deduplicación espaciotemporal por categoría

#### 1. GeoResolver `$0` (`packages/geo`)

Resuelve `(lat, lng)` hacia `{ claveColonia, colonia, calle, numero, entrecalle1, entrecalle2 }` sin depender de Google Geocoding:

1. **Capa 1 — Geofence Municipal INEGI `11007` (Celaya, Gto.):** valida en PostGIS `ST_Contains(celaya_boundary.geom, point)`. Si un evaluador abre la app fuera del municipio de Celaya y la foto no contiene EXIF dentro de Celaya, el API devuelve `outsideMunicipality: true` y la interfaz ofrece probar en 1 toque con una ubicación demostrativa verificada en Zona Centro (`20.52281, -100.81427`, `claveColonia: 2`, activando `SIAC_TEST_PREFIX=true`).
2. **Capa 2 — Polígonos oficiales SEPOMEX / INEGI en PostGIS (`0 ms`, `$0`):** ejecuta `ST_Contains(colonia_polygons.geom, point)` contra la cartografía de asentamientos urbanos y comunidades rurales de Celaya pre-mapeada en el *seed* a su `claveColonia` exacta de `catalogoColonias.json`. Resuelve de forma geométrica ~90 % de los reportes sin llamadas externas.
3. **Capa 3 — Geocodificación inversa `$0` cacheada por celda `geohash-7` (`~153 m × 153 m`) + `COLONIA_CANONICAL_OVERRIDES` + `pg_trgm`:**
   - Para poblar `calle`, `numero` (`"S/N"` por defecto) y `entrecalle1/entrecalle2` (o la colonia cuando el punto cae en frontera de polígono), busca primero `geohash7` en la tabla `geo_cache`. Solo en *cache miss* consulta **Photon (Komoot OSM)** con respaldo **Nominatim** (cumpliendo `User-Agent` identificable y ≤ 1 req/s).
   - Para mapear nombres de colonia devueltos por OSM/ciudadano hacia `catalogoColonias.json`, limpia acentos, dobles espacios y prefijos (`COL.`, `FRACC.`, `UNID. HAB.`, `CONJ. HAB.`), consulta primero el diccionario curado **`COLONIA_CANONICAL_OVERRIDES`** (abajo) y, si no figura, aplica similitud por trigramas `pg_trgm` (`WHERE clave_colonia <> 1 ORDER BY similarity DESC, clave_colonia ASC`).

**Diccionario `COLONIA_CANONICAL_OVERRIDES` (IDs 100 % verificados en `fixtures/siac/catalogoColonias.json`):**

```ts
export const COLONIA_CANONICAL_OVERRIDES: Record<string, { claveColonia: number; nombre: string }> = {
  "CENTRO":                             { claveColonia: 2,   nombre: "ZONA CENTRO" },
  "CELAYA CENTRO":                      { claveColonia: 2,   nombre: "ZONA CENTRO" },
  "ZONA CENTRO":                        { claveColonia: 2,   nombre: "ZONA CENTRO" },
  "ALAMEDA":                            { claveColonia: 3,   nombre: "ALAMEDA" },
  "INSURGENTES":                        { claveColonia: 9,   nombre: "INSURGENTES" },
  "LAS INSURGENTES":                    { claveColonia: 962, nombre: "LAS INSURGENTES" }, // desempata 962 vs 963 (H16)
  "CD INDUSTRIAL":                      { claveColonia: 26,  nombre: "CD. INDUSTRIAL CELAYA" },
  "CIUDAD INDUSTRIAL":                  { claveColonia: 26,  nombre: "CD. INDUSTRIAL CELAYA" },
  "LAS MARGARITAS":                     { claveColonia: 35,  nombre: "LAS MARGARITAS" },  // desempata 35 vs 964 (H16)
  "10 DE ABRIL":                        { claveColonia: 47,  nombre: "10 DE ABRIL" },
  "VILLAS DEL BAJIO":                   { claveColonia: 241, nombre: "VILLAS DEL BAJIO" },
  "LA CRUZ":                            { claveColonia: 300, nombre: "LA CRUZ" },         // unifica 300 vs 387 "COL.  LA CRUZ"
  "LA AURORA":                          { claveColonia: 332, nombre: "LA AURORA" },       // unifica 332 vs 395 "COL. LA AURORA"
  "MONTE BLANCO":                       { claveColonia: 343, nombre: "MONTE BLANCO" },    // unifica 343 vs 60 "COL. MONTE BLANCO"
  "SANTA ANITA":                        { claveColonia: 373, nombre: "SANTA ANITA" },     // unifica 373 vs 314 "COL. SANTA ANITA"
  "LOS ARENALES":                       { claveColonia: 800, nombre: "LOS ARENALES" },    // sanea 18 espacios finales en 800
  "UNIDAD HABITACIONAL MIGUEL ALEMAN":  { claveColonia: 955, nombre: "UNIDAD HABITACIONAL MIGUEL ALEMAN" }, // sanea minusculas en 955
  "EXCELARIS":                          { claveColonia: 956, nombre: "EXCELARIS" },       // unifica 956 vs 148 "FRACC. EXELARIS"
  "EXELARIS":                           { claveColonia: 956, nombre: "EXCELARIS" },
  "RESURRECCION":                       { claveColonia: 959, nombre: "RESURRECCIÓN" },    // corrige errata 18 "RESURECCIÓN"
  "RESURECCION":                        { claveColonia: 959, nombre: "RESURRECCIÓN" },
};
```

#### 2. Reglas de deduplicación espaciotemporal por categoría (`apps/api/src/services/duplicates.ts`)

Un radio único de 75 m fusiona por error dos luminarias distintas o pasa por alto que el camión recolector omitió toda una calle. La deduplicación en PostGIS evalúa reportes abiertos (`estado IN ('PENDING_COMMIT', 'COMMITTING', 'RECIBIDO', 'EN_PROCESO', 'PENDIENTE_CANALIZACION')`) según la física de cada categoría:

| Categoría / Subtipo | Criterio espacial en PostGIS | Ventana temporal activa | Acción cuando coincide (`pCalibrated ≥ 0.82`) |
|---|---|---|---|
| **`BACHE`** (`BACHE`, `SOCAVON`, `HUNDIMIENTO_ASFALTO`) | `ST_DWithin(location, $pt, 25)` (`≤ 25 m`) | Últimos `30 días` | Suma `+1 apoyo` automático (`UNIDO_DUPLICADO`), vincula `install_id` para push y evita duplicar folio |
| **`LUMINARIA` puntual** (`LAMPARA_APAGADA`, `POSTE_*`, etc.) | `ST_DWithin(location, $pt, 25)` (`≤ 25 m`) | Últimos `14 días` | Suma `+1 apoyo` automático sobre el poste/luminaria existente |
| **`CIRCUITO_APAGADO` / `VIALIDAD_SIN_LUZ`** (`109/3`, `109/153`) | `ST_DWithin(location, $pt, 120)` (`≤ 120 m`) | Últimos `7 días` | Agrupa los reportes vecinos del mismo apagón de cuadra bajo el folio `109/3` |
| **`ARBOL` · `BASURA_ESCOMBRO` · `ESPACIO_PUBLICO`** | `ST_DWithin(location, $pt, 35)` (`≤ 35 m`) | Últimos `14 días` (`7 días` en `BASURA_EN_VIA`) | Suma `+1 apoyo` al mismo punto de acumulación, árbol o área verde |
| **`ANIMAL_MUERTO` · `ENJAMBRE_ABEJAS`** | `ST_DWithin(location, $pt, 30)` (`≤ 30 m`) | Últimos `3 días` (`72 h`) | Suma `+1 apoyo` y actualiza evidencia reciente si aplica |
| **`RECOLECCION`** (`NO_PASO_RUTA`, `RECOLECCION_DOMICILIARIA`) | **Misma `clave_colonia` + misma `calle_norm`** (o `≤ 150 m` si no hay calle) | Últimas **`18 horas`** | Consolida la omisión del camión de ese turno en toda la cuadra sin inundar Aseo Público |
| **`TRANSPORTE_PUBLICO`** (`14/63–74`) | **No se auto-fusiona por GPS** (unidades en movimiento) | Solo `Idempotency-Key` exacta | Cada queja de unidad/chofer genera su propio folio independiente en SIAC |

En todos los casos agrupados, la tarjeta ciudadana muestra *"Ya estaba reportado en tu cuadra (folio #49311); sumamos tu apoyo para darle prioridad"* e incluye el botón explícito **"Es otro problema distinto"** (`forceNew: true`) por si existen dos fallas contiguas diferentes.

---

### 5.6 Seguimiento de estatus en SIAC (Cron cada 10 min + refresco bajo demanda)

**Endpoints de seguimiento:** `GET /v1/reports/:id` y `GET /v1/reports/by-folio/:folio` (donde `:folio` pasa por `z.coerce.number().int().positive()` antes de tocar SOAP para neutralizar el HTTP 500 de `.NET`, H7).

```json
{
  "reportId": "rep_01936f2a7c1e",
  "folio": 49412,
  "estado": "EN_PROCESO",
  "estadoSiac": { "codigo": 2, "texto": "EN PROCESO" },
  "slaDias": 1,
  "venceEl": "2026-12-09",
  "apoyos": 5,
  "timeline": [
    { "paso": "CAPTURADO",      "at": "2026-12-08T19:42:10-06:00", "fuente": "APP",  "detalle": null },
    { "paso": "CLASIFICADO_IA", "at": "2026-12-08T19:42:12-06:00", "fuente": "IA",   "detalle": "Circuito apagado | p=94% | calibrado" },
    { "paso": "RECIBIDO",       "at": "2026-12-08T19:42:17-06:00", "fuente": "SIAC", "detalle": "Folio SIAC #49412" },
    { "paso": "EN_PROCESO",     "at": "2026-12-09T08:30:00-06:00", "fuente": "SIAC", "detalle": "Cuadrilla asignada turno matutino" },
    { "paso": "RESUELTO",       "at": null,                        "fuente": null,   "detalle": null }
  ],
  "observaciones": ["Cuadrilla asignada turno matutino"],
  "ultimaConsultaSiac": "2026-12-09T08:40:00-06:00"
}
```

- **Mapeo canónico alineado a `Bases.md` §3:** `1 NUEVO → RECIBIDO` · `2 EN PROCESO → EN_PROCESO` · `3 TERMINADO → RESUELTO` · `4 NO PROCEDE → NO_PROCEDE`.
- **Doble mecanismo de actualización `$0`:**
  1. **Cron Trigger nativo de Cloudflare Workers (`*/10 * * * *`, `$0`):** ejecuta tanto el *sweeper* de commits huérfanos (§5.2) como el *poller* de hasta 25 folios abiertos por corrida (`estado IN ('RECIBIDO', 'EN_PROCESO') AND folio IS NOT NULL ORDER BY last_polled_at ASC NULLS FIRST`). Si detecta un cambio de código o nueva observación tras deduplicar `(estatus, fechaModificacion)` en `America/Mexico_City` (H6), inserta en `report_events`, actualiza `reports.estado` y envía notificación vía **Expo Push** al autor y a todos los `supporters`.
  2. **Refresco bajo demanda con *cooldown* de 60 s (`GET /v1/reports/:id?refresh=1`):** al deslizar para actualizar (*pull-to-refresh*) en la app o durante la demo en vivo, si `last_polled_at < now() - interval '60 seconds'`, el BFF consulta `ConsultaEstatusReporteSIAC` en tiempo real y devuelve la línea de tiempo actualizada al instante.

---

### 5.7 Esquema completo de base de datos en Supabase Postgres + PostGIS (cero PII)

```sql
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Dispositivos anonimos autenticados por HMAC (X-Install-Token) sin cuentas ni PII
CREATE TABLE installs (
  id                 uuid PRIMARY KEY,
  secret_sha256      text NOT NULL,
  expo_push_token    text,
  platform           text CHECK (platform IN ('ios', 'android', 'web')),
  window_started_at  timestamptz NOT NULL DEFAULT now(),
  req_count_window   integer NOT NULL DEFAULT 0,
  created_at         timestamptz NOT NULL DEFAULT now()
);

-- Catalogo SIAC de colonias saneado + poligonos SEPOMEX/INEGI para cruce local 0 ms
CREATE TABLE siac_colonias (
  clave_colonia      integer PRIMARY KEY CHECK (clave_colonia <> 1),
  nombre_raw         text NOT NULL,
  nombre_norm        text NOT NULL
);
CREATE INDEX idx_siac_colonias_trgm ON siac_colonias USING GIN (nombre_norm gin_trgm_ops);

CREATE TABLE colonia_polygons (
  id                 serial PRIMARY KEY,
  clave_colonia      integer NOT NULL REFERENCES siac_colonias(clave_colonia),
  fuente             text NOT NULL, -- 'INEGI' | 'SEPOMEX'
  geom               geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX idx_colonia_polygons_geom ON colonia_polygons USING GIST (geom);

-- Cache geoespacial por celda geohash-7 (~153 m) para Photon/Nominatim
CREATE TABLE geo_cache (
  geohash7           text PRIMARY KEY,
  clave_colonia      integer REFERENCES siac_colonias(clave_colonia),
  calle              text NOT NULL,
  numero             text NOT NULL DEFAULT 'S/N',
  entrecalle1        text NOT NULL DEFAULT '',
  entrecalle2        text NOT NULL DEFAULT '',
  fetched_at         timestamptz NOT NULL DEFAULT now()
);

-- Cache de clasificacion IA por contenido (24 h) para proteger cuotas gratuitas el 14-dic
CREATE TABLE ai_cache_sha256 (
  hash_sha256        text PRIMARY KEY,
  input_mode         text NOT NULL,
  verdict_json       jsonb NOT NULL,
  provider_id        text NOT NULL,
  expires_at         timestamptz NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);

-- Salud y cuotas RPD compartidas entre instancias serverless para el pool IA $0
CREATE TABLE provider_health (
  provider_id        text PRIMARY KEY,
  family             text NOT NULL, -- 'google' | 'meta-groq' | 'mistral' | 'openrouter-open' | 'self-hosted'
  consecutive_fails  smallint NOT NULL DEFAULT 0,
  circuit_open_until timestamptz,
  rpd_count          integer NOT NULL DEFAULT 0,
  rpd_date           date NOT NULL DEFAULT CURRENT_DATE,
  last_error         text,
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- Tabla central de reportes gobernada por la maquina de estados transaccional (§5.2)
CREATE TABLE reports (
  id                        text PRIMARY KEY,
  client_id                 uuid NOT NULL UNIQUE,
  install_id                uuid NOT NULL REFERENCES installs(id),
  folio                     integer,
  estado                    text NOT NULL CHECK (estado IN (
                              'PENDING_COMMIT', 'COMMITTING', 'HALTED_FOR_CORRECTION', 'CORRECTED_READY',
                              'RECIBIDO', 'EN_PROCESO', 'RESUELTO', 'NO_PROCEDE',
                              'PENDIENTE_CANALIZACION', 'UNIDO_DUPLICADO', 'RECHAZADO_O_REDIRIGIDO',
                              'NEEDS_RECONCILIATION'
                            )),
  routing_status            text NOT NULL CHECK (routing_status IN ('ROUTED', 'ROUTING_PENDING', 'EXTERNAL_REDIRECT', 'REJECTED')),
  input_mode                text NOT NULL CHECK (input_mode IN ('PHOTO_ONLY', 'TEXT_ONLY', 'AUDIO_ONLY', 'PHOTO_AND_TEXT')),
  anillo                    text CHECK (anillo IN ('P0', 'P1')),
  categoria                 text NOT NULL,
  subtipo                   text NOT NULL,
  clave_area                integer CHECK (clave_area IS NULL OR clave_area NOT IN (19, 82, 123)),
  clave_servicio            integer CHECK (clave_servicio IS NULL OR clave_servicio NOT IN (37, 39, 40, 59, 80)),
  clave_colonia             integer REFERENCES siac_colonias(clave_colonia) CHECK (clave_colonia IS NULL OR clave_colonia <> 1),
  calle_norm                text,
  address_json              jsonb NOT NULL,
  location                  geography(Point, 4326) NOT NULL,
  location_source           text NOT NULL,
  severidad                 smallint CHECK (severidad BETWEEN 1 AND 5),
  p_raw                     real,
  p_calibrated              real,
  decidido_por              text,
  ai_strategy               text NOT NULL DEFAULT 'free_ensemble',
  sla_dias                  smallint,
  peticion_ascii            varchar(480),
  evidence_storage_path     text,
  evidence_token            text UNIQUE,
  observacion_objetiva_json jsonb,
  posible_captura_pantalla  boolean NOT NULL DEFAULT false,
  is_test_probe             boolean NOT NULL DEFAULT false,
  apoyos_count              integer NOT NULL DEFAULT 1,
  parent_report_id          text REFERENCES reports(id),
  commit_after              timestamptz,
  commit_attempts           smallint NOT NULL DEFAULT 0,
  last_polled_at            timestamptz,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_reports_location_gist ON reports USING GIST (location);
CREATE INDEX idx_reports_pending_sweep ON reports (commit_after) WHERE estado = 'PENDING_COMMIT';
CREATE INDEX idx_reports_active_poll   ON reports (last_polled_at NULLS FIRST)
  WHERE estado IN ('RECIBIDO', 'EN_PROCESO') AND folio IS NOT NULL;
CREATE INDEX idx_reports_recoleccion   ON reports (clave_colonia, calle_norm, created_at DESC)
  WHERE categoria = 'RECOLECCION';

-- Auditoria de cada etapa del ensamble IA y telemetria del bake-off
CREATE TABLE ai_calls (
  id                        bigserial PRIMARY KEY,
  report_id                 text REFERENCES reports(id) ON DELETE CASCADE,
  stage                     smallint NOT NULL,
  provider_id               text NOT NULL,
  subtipo                   text,
  p_raw                     real,
  p_calibrated              real,
  posible_captura_pantalla  boolean NOT NULL DEFAULT false,
  latency_ms                integer NOT NULL,
  error_code                text,
  created_at                timestamptz NOT NULL DEFAULT now()
);

-- Etiquetas humanas capturadas cuando el usuario usa la ventana de Corregir
CREATE TABLE corrections (
  id                        bigserial PRIMARY KEY,
  report_id                 text NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  from_categoria            text NOT NULL,
  from_subtipo              text NOT NULL,
  to_categoria              text NOT NULL,
  to_subtipo                text NOT NULL,
  created_at                timestamptz NOT NULL DEFAULT now()
);

-- Apoyos vecinales (+1 apoyo) para notificar a todos los ciudadanos interesados
CREATE TABLE supporters (
  report_id                 text NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  install_id                uuid NOT NULL REFERENCES installs(id) ON DELETE CASCADE,
  created_at                timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (report_id, install_id)
);

-- Historial inmutable de eventos de la linea de tiempo ciudadana
CREATE TABLE report_events (
  id                        bigserial PRIMARY KEY,
  report_id                 text NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  paso                      text NOT NULL,
  siac_codigo               smallint,
  detalle                   text,
  observacion_siac          text,
  fuente                    text NOT NULL, -- 'APP' | 'IA' | 'SIAC'
  evento_at                 timestamptz NOT NULL DEFAULT now(),
  UNIQUE (report_id, paso, evento_at)
);

-- Cache persistente de los 3 catalogos SOAP de SIAC (TTL 24 h)
CREATE TABLE catalog_cache (
  catalogo                  text NOT NULL,
  clave_area                integer NOT NULL DEFAULT 0,
  payload                   jsonb NOT NULL,
  fetched_at                timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (catalogo, clave_area)
);
```

**Garantía de Cero PII y soberanía sobre niveles gratuitos:** la base de datos en Supabase no posee columnas para nombre, domicilio del solicitante, teléfono ni correo electrónico. Las fotografías almacenadas en Supabase Storage (`1 GB` gratuito sin tarjeta) pasan previamente por eliminación de EXIF y difuminado de rostros/placas sobre las coordenadas detectadas, y las llamadas a proveedores gratuitos de IA jamás incluyen datos personales ni coordenadas exactas del ciudadano.

---

## 6. Hoja de ruta por sprints (29 nov → 15 dic), Definition of Done y matriz de riesgos

**Distribución sugerida para equipo estudiantil de 2 a 4 integrantes** (en equipos de 2 personas se fusionan los roles `1+4` y `2+3`):

1. **Móvil y Accesibilidad UX:** Expo Go, captura multimodal, WebView MapLibre, Outbox SQLite y WCAG 2.2 AA.
2. **Backend, SIAC y Geodatos:** Hono en Workers/Render, FSM en Supabase Postgres, `SiacSoapGateway` y `packages/geo`.
3. **IA, Calibración y Evaluación Científica:** adapters `$0`, `calibrator.ts`, consenso sin sesgo y `run-bakeoff.ts`.
4. **QA, Datos de Campo y Narrativa:** recolección de dataset en Celaya, pruebas Maestro E2E, ficha `/e/:token` y video ≤ 3 min.

**Niveles de prioridad:** `P0` = requisito indispensable de `Bases.md` · `P1` = diferenciador competitivo de alto impacto · `P2` = deseable solo si `P0` y `P1` están cerrados antes del 10-dic.

### Sprint 0 — Dom 29 nov (hoy): Arranque, validación `:9095` y cuentas `$0` sin tarjeta

- [ ] Enviar las preguntas de validación Día 0 a los organizadores (§2.4: `claveServicio` para Baches en área `157`, criterio oficial para animales muertos y confirmación de prefijo de pruebas).
- [ ] Inicializar monorepo (`pnpm` + Turborepo + Biome + TS `strict`), esqueleto `apps/mobile` (100 % compatible con Expo Go) y `apps/api` (Hono).
- [ ] Crear cuentas **100 % gratuitas sin tarjeta**: Cloudflare Workers, Render Free, `cron-job.org`, Supabase Free (activar extensiones `postgis` y `pg_trgm` + bucket público `evidences`), Expo/EAS Free, Google AI Studio, Groq Cloud, Mistral La Plateforme (*Experiment*) y OpenRouter.
- [ ] **Prueba de humo de red hacia `:9095` hoy mismo:** desplegar un endpoint `/health/siac` en Cloudflare Workers y en Render Free que lea en vivo `http://td.celaya.biz:9095/WebService.asmx?WSDL` y `ConsultaCatalogosSIAC` (`catalogoAreas`), confirmando conectividad saliente limpia hacia el puerto `:9095`.
- [ ] **Doble vía iOS `$0` desde el Día 0:** iniciar gestión con la institución educativa (u organizadores) para acceso al *iOS Developer University Program* (TestFlight) y verificar en paralelo la apertura inmediata del proyecto en un iPhone físico mediante **Expo Go**.
- **DoD Sprint 0:** `pnpm dev` levanta móvil y BFF; lectura real desde la nube hacia SIAC `:9095` y Supabase en verde; `gitleaks` configurado en pre-commit y CI.

### Sprint 1 — Lun 30 nov → Jue 3 dic: Vertical Slice E2E completo y captura de dataset (`P0`)

- [ ] Implementar `packages/contracts` (Zod v4: 4 modos de entrada, `observacion_objetiva`, estados de la FSM transaccional y `DENYLIST_SERVICE_IDS`).
- [ ] Implementar `packages/siac-gateway`: `SiacSoapGateway` (orden XSD `.NET ASMX` de 11 elementos, `escapeXml`, `parseTagValue: false`, errores normalizados H6–H8/H17) + `MockGateway` con `fixtures/siac/` + pruebas de contrato en Vitest.
- [ ] Ejecutar **1 registro controlado de humo** (`PRUEBA TECNICA - NO ATENDER`) contra el SIAC de pruebas para certificar `Column1` (S1/H12) y guardar el snapshot en `fixtures/siac/registro.json`.
- [ ] Implementar `packages/geo`: Geofence `11007` Celaya + carga de polígonos SEPOMEX/INEGI en PostGIS + cliente Photon/Nominatim con caché `geohash-7` + `COLONIA_CANONICAL_OVERRIDES`.
- [ ] **Vertical Slice E2E completo al día 4:** conectar captura móvil (lectura de GPS EXIF previa a `expo-image-manipulator` a `1024 px` + nota de voz `expo-audio`) → BFF con `rules.ts` + **Gemini Flash Free** + **Groq Whisper Free** + subida a Supabase Storage → FSM atómica en Postgres (`PENDING_COMMIT → COMMITTING → RECIBIDO`) → pantalla móvil mostrando el folio real de SIAC.
- [ ] Generar el primer **APK nativo** (`eas build -p android --profile preview`) y salir en equipo por Celaya usando la app en modo captura (*dogfooding* con `MUNICIPAL_GATEWAY=mock`) para reunir las 120–150 incidencias reales del dataset.
- **DoD Sprint 1:** un reporte real con foto o voz capturado desde un Android (APK) y un iPhone (Expo Go) clasifica con IA, detecta la colonia automáticamente y devuelve un folio real del SIAC de pruebas en `< 6 s`.

### Sprint 2 — Vie 4 → Lun 7 dic: *Bake-off* multi-proveedor `$0`, calibrador, deduplicación y congelamiento nativo (`P0/P1`)

- [ ] **Vie 4:** etiquetado cruzado por pares de `packages/ai/evals/labels.csv` (120–150 casos en los 4 modos + inválidos + JUMAPA + predios privados); integración de **Groq Vision Free**, **Mistral Pixtral Free** y **OpenRouter `:free`**, caché `ai_cache_sha256` y tabla global `provider_health`.
- [ ] **Sáb 5:** corrida de `run-bakeoff.ts` sobre `dev` (60 %), refinamiento del prompt de inventario objetivo y entrenamiento de `calibrator.ts` (`fit-calibrator.ts`).
- [ ] **Dom 6:** **evaluación única sobre `test` sellado (40 %)** → publicación automática de `packages/ai/evals/leaderboard.md` (macro-F1, ECE, Brier Score, autonomía, latencia) y fijación definitiva del umbral $\tau$.
- [ ] **Lun 7:** orquestación paralela `Promise.all` en BFF; deduplicación espaciotemporal por categoría en PostGIS con auto-apoyo (`+1 vecino`); difuminado *server-side* de rostros y placas antes de Supabase Storage; **congelamiento estricto de dependencias nativas móviles**, publicación del canal público `eas update` para **Expo Go** y generación de build iOS (TestFlight institucional y/o `.ipa` firmado vía Xcode Personal Team).
- **DoD Sprint 2:** macro-F1 ≥ `0.90` y autonomía ≥ `90 %` en `test`; ECE ≤ `0.06`; `p95 ≤ 6 s`; 0 ruteos a `DENYLIST_SERVICE_IDS`; paridad funcional iOS y Android verificada.

### Sprint 3 — Mar 8 → Jue 10 dic: Accesibilidad WCAG 2.2 AA, Outbox offline, ficha SSR y Modo Jurado (`P1`) — *cierre oficial de desarrollo (`Bases.md` §5)*

- [ ] Tarjeta de confirmación autónoma con barra fluida de 4 s (`Enviar ahora` / `Corregir` atómico vía `POST /hold`) y **modo sin temporizador automático** al detectar VoiceOver o TalkBack (WCAG 2.2.1).
- [ ] Revisión integral WCAG 2.2 AA: contraste ≥ 4.5:1, áreas táctiles ≥ 48×48 dp, escalado dinámico de fuente y háptica.
- [ ] **Outbox *offline-first*** completo en `expo-sqlite` + sincronización resiliente; vista "Mis reportes" con mapa **MapLibre GL en WebView + OpenFreeMap**, línea de tiempo de 5 estados, SLA limpio y **Cron Sweeper/Poller `*/10 * * * *`** con notificaciones Push reales.
- [ ] **Ficha web SSR `GET /e/:token`** para cuadrillas municipales (evidencia anonimizada, coordenadas, botón "Abrir en mapas", severidad y apoyos).
- [ ] **Galería de Prueba para el Jurado** dentro de la app (casos reales de Celaya con EXIF GPS intacto y marca `PRUEBA TECNICA - NO ATENDER`), panel `/demo` protegido con `DEMO_ADMIN_PIN` y seguridad `installToken` HMAC + *rate limiting*.
- [ ] Prueba de usabilidad presencial con **5 personas ajenas al equipo** sin instrucciones previas (métrica de éxito y citas para la defensa).
- **DoD Sprint 3 (Jue 10 dic — *Feature Freeze*):** flujos E2E en Maestro en verde para: (1) foto → envío autónomo, (2) nota de voz → Groq Whisper → folio, (3) foto de galería con EXIF GPS, (4) modo avión → outbox → reconexión idempotente, (5) duplicado → `+1 apoyo`, (6) selfie rechazada y foto a monitor permitida con bandera `posible_captura_pantalla`, (7) desvío JUMAPA y bloqueo de poda particular con costo, (8) corrección dentro de los 4 s sin duplicar folio.

### Sprint 4 — Vie 11 → Dom 13 dic: Estabilización, builds finales, video y entrega oficial (`P0`)

- [ ] **Vie 11:** *bug bash* en ≥ 3 dispositivos físicos (Android gama de entrada, Android reciente y iPhone físico); verificación de estado y límites de los 4 proveedores gratuitos de IA; auditoría de cero PII en logs y base de datos.
- [ ] **Sáb 12:** compilación del **APK final de producción** (`eas build -p android --profile preview`), publicación OTA final (`eas update`), actualización en TestFlight institucional y **renovación de la firma gratuita de 7 días** en el iPhone de demostración (vigente hasta el 19-dic, cubriendo el 14 y 15-dic); activación de `cron-job.org` cada 10 min sobre el espejo en Render Free; grabación y edición del **video demostrativo ≤ 3 min** (§7).
- [ ] **Dom 13 — ENTREGA OFICIAL (`Bases.md` §5):** creación del tag `v1.0.0-hackathon` y GitHub Release con: repositorio reproducible desde cero (`README.md` + `.env.example`), escaneo `gitleaks` limpio, ejecutable Android (`.apk`), acceso iOS (enlace TestFlight institucional + QR directo de Expo Go), video demostrativo ≤ 3 min y `packages/ai/evals/leaderboard.md`.
- **DoD de Entrega (13-dic):** ☐ APK instalado desde cero en un teléfono limpio ☐ QR de iOS abierto exitosamente por una persona externa ☐ video ≤ 180 s verificado ☐ Workers + Render espejo + Supabase + SIAC `:9095` operativos ☐ checklist obligatorio §2.1 completo al 100 %.

### Lun 14 dic (Evaluación del Jurado) y Mar 15 dic (Presentación y Premiación)

- [ ] **Congelamiento absoluto (`Code & Deploy Freeze`):** cero cambios en ramas productivas ni migraciones entre el 13-dic 20:00 y el 15-dic 20:00.
- [ ] **Vigilancia pasiva el 14-dic:** monitoreo de `provider_health` (más de 2 500 llamadas `$0` frescas disponibles), latencia del BFF en Cloudflare Workers, espejo caliente en Render Free y disponibilidad de `http://td.celaya.biz:9095`.
- [ ] **Presentación presencial el 15-dic:** ejecución del guion en vivo con Android + iPhone sobre red móvil propia y respaldo local listo (§7).

### Definition of Done (DoD) transversal

- [ ] Tipado estricto de extremo a extremo validado por Zod v4 en `packages/contracts` (cero `any`).
- [ ] Cero servicios que pidan tarjeta de crédito y cero librerías nativas incompatibles con Expo Go.
- [ ] Pruebas unitarias/contrato del caso feliz, de un fallo de red/SOAP y de bloqueo de `DENYLIST_SERVICE_IDS`.
- [ ] Accesibilidad WCAG 2.2 AA comprobada con lector de pantalla activo y mensajes claros en español ciudadano.
- [ ] Degradación controlada ante caída de proveedores de IA o desconexión total de datos móviles.
- [ ] Cero PII almacenada en Supabase, en logs o enviada a modelos gratuitos; EXIF purgado tras extraer GPS y rostros/placas difuminados antes de publicar evidencia.

### Matriz de riesgos y mitigación (R1–R10)

| ID | Riesgo identificado | Prob. | Impacto | Mitigación estructural en v3 |
|---|---|---|---|---|
| **R1** | Agotamiento de cuota gratuita o error `429` en un proveedor de IA durante la evaluación del 14-dic | Media | Alto | Pool multi-familia `$0` (> 2 500 RPD sumando Gemini AI Studio + Groq + Mistral + OpenRouter `:free`), imágenes a `1024 px`, caché `SHA-256` (24 h), `installToken` + *rate limit* y *circuit breaker* compartido en Postgres (`provider_health`). |
| **R2** | Falta de cuenta individual Apple Developer de USD $99 con tarjeta para distribuir en iOS | Alta | Crítico | Estrategia iOS `$0` de triple capa: (1) solicitud Día 0 al *University Program* institucional / organizadores para TestFlight, (2) compatibilidad **100 % con Expo Go** mediante QR público instantáneo, y (3) `.ipa` instalado en el iPhone físico del equipo con firma gratuita de 7 días renovada el 12-dic. |
| **R3** | Condición de carrera en la ventana de 4 s sobre serverless (folios perdidos al congelarse el Worker o duplicados al corregir) | Media | Crítico | Máquina de estados atómica en Postgres (`UPDATE ... SET estado='COMMITTING' WHERE estado IN ('PENDING_COMMIT','CORRECTED_READY') RETURNING *`) + endpoint `/hold` instantáneo + *Cron Sweeper* cada 10 min. |
| **R4** | Bloqueo de salida hacia el puerto `:9095` o caída temporal del servidor `td.celaya.biz:9095` | Media | Alto | Prueba de humo real en Sprint 0 desde Cloudflare Workers y Render Free; espejo activo listo para conmutar; túnel `cloudflared` de emergencia desde red local y `MockGateway` con snapshots reales avisando en UI. |
| **R5** | Ruteo accidental de un reporte ciudadano a un servicio municipal **con cobro** (`37, 39, 40, 59`), cita interna (`80`) o área administrativa (`19, 82, 123`) | Media | Alto | `DENYLIST_SERVICE_IDS` (`[37, 39, 40, 59, 80]`) y `EXCLUDED_AREA_IDS` (`[19, 82, 123]`) inmutables verificados por test en CI y en `SiacSoapGateway` antes de emitir XML; aviso preventivo cuando la IA detecta predio particular. |
| **R6** | Área de Baches (`claveArea = 157`, H2) sin servicios activos en el entorno de pruebas de SIAC | Confirmado | Medio | Consulta oficial en Día 0; estado explícito `PENDIENTE_CANALIZACION` (`ROUTING_PENDING`) que resguarda foto y GPS sin ensuciar otra dependencia, más servicio sintético `157/9001` identificado en modo demostración. |
| **R7** | Falsos rechazos el 14-dic cuando un juez toma foto al monitor de su computadora o sube una imagen de galería | Alta | Alto | Extracción previa de GPS EXIF en fotos de galería, política que registra `posible_captura_pantalla: true` en auditoría sin bloquear incidencias viales reales, y **Galería de Prueba Guiada** integrada. |
| **R8** | Sesgo de confirmación entre etapas de IA o respuestas JSON inválidas en modelos secundarios | Media | Medio | `responseSchema` estricto en Gemini Flash (Etapa 1), bucle de 1 reintento con error Zod en proveedores secundarios, `calibrator.ts` ajustado en `dev` y Etapa 2 ciega que solo ve foto cruda + texto ciudadano. |
| **R9** | Campos `null` silenciosos o texto corrupto (*mojibake*) al invocar `.NET ASMX` (`RegistraReporteSIAC`, H17) | Media | Alto | Emisión determinista de los 11 nodos en el orden exacto del WSDL, `escapeXml()`, `parseTagValue: false` y plantilla `peticion` restringida a ASCII/Latin-1 limpio (`≤ 480` chars). |
| **R10** | Exposición de rostros, placas o datos personales en niveles gratuitos de IA o en enlaces de evidencia | Media | Alto | Envío de **cero PII** a proveedores de IA, difuminado *server-side* de rostros y placas antes de escribir en Supabase Storage, tokens aleatorios de 128 bits en Base64URL (`22` caracteres) en `/e/:token` y contacto guardado solo en `expo-secure-store`. |

---

## 7. Guion estratégico (video ≤ 3 min, defensa ante jurado Gobierno + Academia y fuentes)

### 7.1 Guion cronometrado escena por escena (≤ 3:00 min)

**Mensaje central:** *"Reportar un desperfecto en Celaya debe tomar lo mismo que tomar una foto: diez segundos, cero formularios y cero conocimiento del organigrama municipal. Nuestra IA calibrada decide, protege al ciudadano y entrega evidencia lista para la cuadrilla a costo cero."*

| Tiempo | Escena visual y acción en vivo | Qué demuestra ante la rúbrica |
|---|---|---|
| **0:00–0:15** | **El contraste (gancho):** pantalla dividida entre un formulario tradicional (11 campos, 24 filas de áreas técnicas, 423 colonias) y *Celaya Reporta* abriendo directo en cámara con cronómetro en vivo. | **UX/UI (25 %):** eliminación radical de fricción cognitiva. |
| **0:15–0:45** | **Foto en calle desde iPhone (Expo Go / TestFlight):** captura de varias luminarias apagadas en Zona Centro → GeoResolver ubica `ZONA CENTRO (claveColonia 2)` en `0 ms` → Gemini Flash + `calibrator.ts` enrutan a `109 / 3 Circuito Apagado (SLA 1 día)` → ventana de 4 s sin tocar nada → commit atómico → **folio real de SIAC** y apertura de la ficha SSR `/e/:token` de la cuadrilla (~10 s totales). | **IA sin intervención (30 %) + Integración SIAC e iOS (25 %)**. |
| **0:45–1:08** | **Solo voz desde Android (APK nativo):** el usuario pulsa hablar y dice *"no pasó el camión de la basura hoy en mi cuadra"* (`expo-audio` → Groq Whisper `< 400 ms`) → clasificado en `106 / 155 No pasó la ruta de recolección` → folio real. | **Multimodalidad ("descripción o foto") + Multiplataforma nativa (25 %)**. |
| **1:08–1:38** | **Bajo el capó (`/demo` con PIN):** visualización de `Promise.all`, separación entre `observacion_objetiva` e hipótesis, probabilidad calibrada $p_{\text{cal}} = 0.94$, y un caso ambiguo donde el árbitro independiente **Groq Vision** evalúa la foto cruda sin sesgo de confirmación y **Mistral Pixtral** desempata. Costo en pantalla: **USD $0.00**. | **Precisión y rigor científico de IA (30 %)**. |
| **1:38–2:02** | **Protección ciudadana y reglas reales del municipio:** (1) selfie rechazada con trato amable; (2) fuga de agua redirigida al portal oficial de JUMAPA; (3) solicitud de poda dentro de casa particular detenida por `DENYLIST_SERVICE_IDS` para evitar cobro sorpresa (`105/39`); (4) segundo vecino reportando la misma falla → PostGIS suma **"+1 apoyo"** sin duplicar folio. | **Innovación práctica + dominio profundo de SIAC (20 %)**. |
| **2:02–2:20** | **Zonas rurales sin cobertura (*Offline-First*):** activación de modo avión → captura guardada en Outbox `expo-sqlite` → reconexión → sincronización automática con bloqueo atómico SQL y un único folio emitido. | **Integración robusta y accesibilidad territorial (25 %)**. |
| **2:20–2:40** | **Seguimiento proactivo:** el Cron Poller detecta actualización en SIAC → notificación Push en vivo *"Tu reporte #49412 cambió a EN PROCESO"* → línea de tiempo interactiva hasta `RESUELTO` con SLA y nota de atención (aceleración de demo indicada explícitamente). | **Módulo de seguimiento completo (20 %)**. |
| **2:40–3:00** | **Cierre de viabilidad real:** tabla del *bake-off* (`dev/test`, macro-F1 ≥ 0.90, curva ECE, autonomía ≥ 90 %), operación 100 % `$0` hoy y arquitectura lista para **autoalojar modelos abiertos MIT/Apache en servidores del Ayuntamiento de Celaya** con soberanía total de datos. | **Viabilidad gubernamental y sustento académico (20 %)**. |

### 7.2 Estrategia de defensa para el Jurado Mixto (`Bases.md` §6)

El jurado está integrado por **2 representantes del Gobierno Municipal de Celaya** y **2 representantes del sector académico/científico**. La presentación y las diapositivas de respaldo hablan el idioma exacto de ambos perfiles:

1. **Argumentos clave para los 2 jueces del Gobierno Municipal:**
   - **Adopción inmediata sin tocar SIAC ni pedir presupuesto:** el BFF se conecta al `WebService.asmx` actual respetando su esquema SOAP `.NET`, y resuelve la carencia histórica de fotografías y coordenadas en `RegistraReporteSIAC` mediante la ficha web ligera `/e/:token` embebida en `peticion`.
   - **Cuidado político y administrativo del ciudadano:** nuestra auditoría detectó servicios con cobro particular en el catálogo activo (`37, 39, 40, 59`), citas internas (`80`) y el catálogo vacío de Baches (`157`). En vez de generar cobros sorpresa o enviar baches a Aseo Público, aplicamos `DENYLIST_SERVICE_IDS` y un estado `PENDIENTE_CANALIZACION` listo para reenviar en cuanto Informática habilite la clave de Baches.
   - **Soberanía de datos municipales:** cuando el municipio pase del piloto a operación permanente, el adapter `AIProvider` permite apuntar a un contenedor local con `MiMo-V2.6-Flash` (MIT) o `Pixtral 12B` (Apache 2.0) dentro del palacio municipal: **cero pagos por token y cero fotos ciudadanas en nubes extranjeras**.

2. **Argumentos clave para los 2 jueces del Sector Académico / Científico:**
   - **Independencia condicional en ensambles multimodales:** demostramos por qué encadenar el texto de un VLM hacia un verificador introduce sesgo de confirmación en entradas puramente visuales (`PHOTO_ONLY`), y cómo nuestro árbitro ciego de distinta familia (`google` + `meta-groq` + `mistral`) descorrelaciona los errores de clasificación.
   - **Calibración probabilística formal (`calibrator.ts`):** no usamos el *score* verbalizado crudo del LLM como si fuera una probabilidad frecuentista; ajustamos un modelo logístico sobre márgenes `top1 - top2`, concordancia léxica y claridad visual en `dev` (60 %) y reportamos **ECE** y **Brier Score** sobre `test` sellado (40 %) para justificar matemáticamente la decisión autónoma.
   - **Retroalimentación humana sin fricción (*Active Learning Loop*):** la ventana atómica de 4 segundos captura correcciones reales en la tabla `corrections` únicamente en el `< 10 %` de casos borde, generando un conjunto curado de *hard negatives* locales de Celaya para reentrenar periódicamente el calibrador.

### 7.3 Preguntas difíciles previstas (Q&A) y respuestas ejecutivas

- ***"¿Qué sucede si la IA se equivoca al enviar sin intervención del usuario?"***
  Tres candados protegen cada envío: (1) solo se envía directo si la probabilidad **calibrada** supera $\tau$; de lo contrario arbitran hasta tres familias distintas de modelos; (2) `DENYLIST_SERVICE_IDS` hace imposible caer en un trámite con costo; y (3) el ciudadano dispone de una ventana atómica de 4 segundos (o confirmación explícita con lector de pantalla) que detiene en Postgres el envío a SIAC antes de emitir el folio.
- ***"¿Cómo aseguran que una arquitectura 100 % gratuita no se caiga por límites de cuota el día de la evaluación o en un pico vecinal?"***
  No dependemos de un solo proveedor gratuito: federamos cuatro plataformas independientes (> 2 500 llamadas/día sin tarjeta), reducimos imágenes a `1024 px`, deduplicamos peticiones idénticas con `SHA-256` en Postgres, protegemos los endpoints con `installToken` HMAC y conmutamos en `< 10 ms` mediante la tabla global `provider_health`. Para operación masiva municipal, el Nivel 2 autoalojado elimina por completo las cuotas externas.
- ***"¿Qué pasa si el ciudadano bloquea su teléfono en el segundo 2 de la ventana de 4 segundos, o toca 'Corregir' justo en el segundo 4?"***
  El estado vive en PostgreSQL (`PENDING_COMMIT`), no en la memoria volátil del teléfono ni de la función serverless. Una sentencia `UPDATE ... WHERE estado = 'PENDING_COMMIT' RETURNING *` garantiza exclusión mutua estricta: o gana `/hold` (deteniendo el envío para corrección) o gana `/commit`, jamás ambos. Y si el usuario cerró la app, el *Cron Sweeper* completa el registro en SIAC y le envía su folio por notificación Push.
- ***"¿Qué ocurre con la privacidad ciudadana al usar niveles gratuitos de IA?"***
  Aplicamos minimización estricta de datos: los proveedores de IA **jamás reciben nombre, teléfono, correo ni coordenadas GPS**, únicamente los píxeles de la vía pública y la frase descriptiva. Además, antes de almacenar la foto en el CDN para la cuadrilla municipal, se purga todo el bloque EXIF y se difuminan rostros y placas vehiculares.
- ***"¿Por qué un reporte de bache aparece como 'Pendiente de canalización' contra el servidor de pruebas?"***
  Porque al auditar `ConsultaCatalogosSIAC` en vivo descubrimos que `claveArea = 157` (*ReportedeBaches*) devuelve actualmente `Table: []` (hallazgo H2). Canalizar un bache a Alumbrado o Aseo corrompería las estadísticas municipales; por eso el sistema lo clasifica con precisión, resguarda evidencia y ubicación en `PENDIENTE_CANALIZACION`, y lo despacha automáticamente en cuanto el catálogo publique la clave activa (y en modo demo mostramos el flujo completo con clave sintética identificada).

### 7.4 Plan B en vivo para la presentación del 15 de diciembre

1. **Red independiente:** los teléfonos de demostración (iPhone + Android) y la laptop se conectan a un *hotspot* celular 4G/5G propio probado previamente en el recinto, sin depender del Wi-Fi compartido del auditorio.
2. **Alta disponibilidad de backend:** si Cloudflare Workers sufriera cualquier incidencia de ruteo regional hacia `:9095`, una variable cambia al espejo caliente en **Render Free** (o al túnel local `cloudflared`).
3. **Contingencia del servidor municipal `:9095`:** si `td.celaya.biz:9095` estuviera en mantenimiento durante los 3 minutos del turno frente al jurado, el panel `/demo` (protegido con `DEMO_ADMIN_PIN`) conmuta a `MockGateway` con los catálogos reales del 29-nov mostrando un aviso visible de transparencia, mientras se enseña un folio real registrado minutos antes.
4. **Respaldo audiovisual local:** copia en `1080p` del video entregado el 13-dic almacenada localmente en la laptop (sin depender de streaming) lista para reproducirse en un clic ante cualquier imprevisto físico.

---

### Fuentes externas consultadas (actualizadas a v3 · 29-nov-2026)

- **Google AI Studio / Gemini API (Free Tier, Structured Outputs y privacidad):** [Gemini API Rate Limits & Free Tier](https://ai.google.dev/gemini-api/docs/rate-limits) · [Structured Outputs (`responseSchema`)](https://ai.google.dev/gemini-api/docs/structured-output) · [Terms of Service (Unpaid Services)](https://ai.google.dev/gemini-api/terms)
- **Groq Cloud (niveles gratuitos sin tarjeta, Vision y Whisper):** [Groq Rate Limits (Free Tier)](https://console.groq.com/docs/rate-limits) · [Groq Speech-to-Text (`whisper-large-v3-turbo`)](https://console.groq.com/docs/speech-text) · [Groq Vision Models](https://console.groq.com/docs/vision)
- **Mistral AI (plan gratuito *Experiment* y pesos abiertos Pixtral Apache 2.0):** [Mistral La Plateforme Pricing & Experiment Tier](https://docs.mistral.ai/getting-started/quickstart/) · [Pixtral Multimodal Capabilities](https://docs.mistral.ai/capabilities/vision/)
- **Modelos multimodales de pesos abiertos y OpenRouter `:free`:** [Xiaomi MiMo-V2.6 Open-Source Family (MIT)](https://openrouter.ai/xiaomi/mimo-v2.6-flash) · [NVIDIA Nemotron Multimodal](https://en.wikipedia.org/wiki/Nemotron) · [OpenRouter Limits & `:free` Models](https://openrouter.ai/docs/limits) · [Tencent Hy4 Flash Open-Weights & Promo Window](https://news.aibase.com/news/32380)
- **Infraestructura `$0` sin tarjeta (Workers, Supabase, Mapas y Geocodificación):** [Cloudflare Workers Free Plan Limits & Cron Triggers](https://developers.cloudflare.com/workers/platform/limits/) · [Supabase Free Tier, PostGIS & Storage](https://supabase.com/docs/guides/database/extensions/postgis) · [MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/) · [OpenFreeMap Vector Tiles](https://openfreemap.org/) · [Photon OSM Geocoder (Komoot)](https://photon.komoot.io/) · [Nominatim Usage Policy](https://operations.osmfoundation.org/policies/nominatim/)
- **Compatibilidad móvil Expo Go y Accesibilidad:** [Expo SDK Modules (`expo-audio`, `expo-sqlite/kv-store`, `expo-image-manipulator`)](https://docs.expo.dev/versions/latest/) · [W3C WCAG 2.2 Understanding SC 2.2.1 Timing Adjustable](https://www.w3.org/WAI/WCAG22/Understanding/timing-adjustable.html)
- **Calibración probabilística de redes neuronales y ensambles:** [Guo et al. (ICML 2017) — *On Calibration of Modern Neural Networks* (ECE & Platt/Temperature Scaling)](https://arxiv.org/abs/1706.04599)
