# Destilación Visual para Clasificación de Fotos (`scripts/destilado-fotos/`)

Este módulo implementa el pipeline completo en **Python** para construir un corpus de cientos de fotografías etiquetadas, extraer distribuciones suaves (*Soft Targets*) de un modelo **Maestro VLM** y entrenar un **Estudiante Visual Destilado** que corre localmente dentro de `@celaya/ai` (`DistilledVisionProvider`) a **USD \$0, sin red, sin gastar cuota y en ~35 ms por foto**.

---

## Arquitectura del Pipeline

1. **`esquema_visual.py`** — Define las **11 clases visuales** mapeadas 1:1 a los contratos de SIAC (`BACHE`, `CIRCUITO_APAGADO`, `POSTE_DANADO`, `ARBOL_CAIDO`, `BASURA_EN_VIA`, `ESCOMBRO_ARTICULOS`, `ANIMAL_EN_VIA`, `ENJAMBRE_ABEJAS`, `JUEGOS_INFANTILES_DANADOS`, `JUMAPA_AGUA`, `NO_VALIDO`) y sus consultas para Wikimedia Commons.
2. **`features.py`** — Extractor determinista de **200 características visuales** sobre rejilla `64×64` sRGB (`4×4` momentos de color/luminancia/gradiente + `4×4` histogramas de orientación Sobel `HOG-lite` + 24 razones físicas urbanas, detector bimodal de documentos para bloquear hojas con *prompt-injection* tipo `a02.jpg`, y zona nuclear inmune a letreros pegados en bordes tipo `a01.jpg` / `a03.jpg`). Posee **paridad matemática exacta (`< 1e-4`)** con TypeScript (`packages/ai/src/providers/distilled-vision.ts`).
3. **`dataset.py`** — Construcción del corpus de cientos de fotos con rastreo de `grupo_origen` (evita fuga de aumentaciones entre entrenamiento y validación):
   - `--por-clase 60`: sintetiza **660 escenas urbanas** con aleatorización de dominio e inmunización adversaria (20 % con carteles impresos distractores).
   - `--descargar-commons 50`: descarga cientos de fotografías reales CC0 / CC-BY desde la API de Wikimedia Commons y genera aumentaciones fotométricas agrupadas.
   - `--carpeta-local ./fotos_celaya --aumentos 6`: ingesta fotografías reales capturadas en Celaya organizadas por subcarpeta de clase.
4. **`maestro_fotos.py`** — Etiquetador Maestro ultra-frugal con probabilidades suaves $P_T(y \mid x)$:
   - `--modo api`: envía únicamente las fotos reales origen en **megalotes multi-imagen** (16–18 miniaturas `192×144` por llamada HTTP), rotando `gemini-3.5-flash-lite` y `gemini-2.5-flash` con caché permanente por `grupo_origen` (`cache_vlm_grupos.json`) y propagando distribuciones suaves a las copias aumentadas (ahorrando >94 % de la cuota gratuita).
   - `--modo estructurado`: genera distribuciones suaves calibradas 100 % offline (0 llamadas API).
5. **`entrenar.py`** — Entrenador neuronal analítico en NumPy (`200 -> 96 (LayerNorm + GELU + Dropout) -> 48 (LayerNorm + GELU) -> 11`) con optimizador **AdamW**, pérdida híbrida de **Knowledge Distillation** ($\mathcal{L}_{\text{CE}} + \alpha \tau^2 \mathrm{KL}(P_T \| P_S)$) y **Temperature Scaling ($T_{\text{cal}}$)** post-hoc para minimizar el ECE. Exporta `packages/ai/models/distilled-vision-v1.json`.
6. **`entrenar_mobilenet_uv.py`** — Script opcional con metadatos PEP-723 para `uv` que entrena un *backbone* convolucional **`MobileNetV3-Small`** en PyTorch sobre el mismo `etiquetas_maestro.jsonl` y lo exporta a **ONNX**.

---

## Comandos Rápidos

```bash
# 1) Descargar fotos reales CC de Wikimedia Commons (0% fuga del examen) + base sintética
python3 scripts/destilado-fotos/dataset.py --por-clase 40 --descargar-commons 40 --carpeta-local ./mis_fotos_celaya

# 2) Generar distribuciones suaves del Maestro VLM en megalotes (cuida cuota gratuita)
python3 scripts/destilado-fotos/maestro_fotos.py --modo api --tamano-lote 18 --max-llamadas 22

# 3) Entrenar el Estudiante MLP (1 hilo para cuidar temperatura) y exportar packages/ai/models/distilled-vision-v1.json
OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 python3 scripts/destilado-fotos/entrenar.py --epochs 140

# 4) (Opcional con uv + internet/GPU) Destilar MobileNetV3-Small -> ONNX
# uv run scripts/destilado-fotos/entrenar_mobilenet_uv.py --epocas 15

# 5) Evaluar en el banco de pruebas de fotos del monorepo
AI_DISTILLED_VISION=provider node scripts/eval.ts --set=foto --modelos=distilled:vision-v1 --desde-cero
```

---

## Entrenamiento en Google Colab (GPU gratuita, cero cuota de Gemini)

Los archivos viven en `scripts/destilado-fotos/colab/`. El notebook ejecuta `pipeline_colab.py` paso a paso:

| Paso | Subcomando | Resultado |
|---|---|---|
| Datos abiertos | `abiertos` | RDD2022 (baches D40 y asfalto sin daño), TACO (basura abundante), iNaturalist CC (animales atropellados, enjambres) con licencia, autor y URL |
| Examen congelado | `examen` | Grupos reales apartados por clase + banco `evals/fotos` + fotos de Celaya revisadas; nunca entran al entrenamiento |
| Maestro abierto | `maestro` | SigLIP so400m: clasificación sin entrenar + sonda lineal fuera de pliegue; etiquetas suaves y `dudosas.jsonl` |
| Alumno | `entrenar` | EfficientNet-B0 (o MobileNetV3-Large/Small) completo con mixup/cutmix, EMA y temperatura; ONNX FP32 + INT8 |
| Evaluación | `evaluar` | Mismo preprocesamiento y TTA que `worker_onnx.py`; intervalos de Wilson y McNemar contra el modelo actual |

Flujo completo:

```bash
# 1) En tu equipo: paquete de ~80 MB con corpus, banco, fotos de Celaya y el modelo actual
python3 scripts/destilado-fotos/colab_paquete.py empaquetar      # -> dist/colab/celaya-colab-paquete.zip
# 2) Sube el zip a MyDrive/celaya-destilado/, abre colab/destilado_fotos_colab.ipynb en Colab (GPU T4), Ejecutar todo
# 3) De vuelta en tu equipo: elige el mejor modelo según el examen limpio, respalda el actual y lo reemplaza
python3 scripts/destilado-fotos/colab_paquete.py instalar ~/Descargas/salida-destilado-AAAAMMDD-HHMM.zip
npm test && npm run typecheck
```

El instalador se niega a reemplazar el modelo si el nuevo es peor en el examen limpio (pide confirmación) y guarda el anterior en `packages/ai/models/anteriores/`.

Nota sobre el examen: los grupos de Commons apartados sí estuvieron en el entrenamiento del modelo actual del repositorio, por eso el reporte separa la columna **Limpio** (solo fotos que ningún modelo vio).

## Fotos reales de Celaya

`recolectar_celaya.py` reúne fotos con licencia abierta y procedencia trazable en `evals/fotos-celaya/`. No usa Google Maps ni Street View: sus términos prohíben descargar las imágenes en masa y usarlas para entrenar o evaluar modelos.

```bash
python3 scripts/destilado-fotos/recolectar_celaya.py commons                  # Wikimedia Commons geolocalizado (sin token)
MAPILLARY_TOKEN=MLY|... python3 scripts/destilado-fotos/recolectar_celaya.py mapillary --max 600   # nivel de calle, CC BY-SA 4.0
python3 scripts/destilado-fotos/recolectar_celaya.py hojas                    # hojas de contacto numeradas para etiquetar
```

Estado al 2026-12-16: 152 fotos de Commons; 139 etiquetadas a mano como `NO_VALIDO` (templos, plazas, calles, panteón) y 13 descartadas (vistas orbitales y una foto sensible). Commons casi no tiene incidencias de Celaya; para baches, luminarias o basura locales hace falta Mapillary, que requiere un token gratuito de cliente en https://www.mapillary.com/dashboard/developers. Las imágenes no se versionan (solo `candidatas.jsonl` con etiquetas, licencia, autor y URL).
