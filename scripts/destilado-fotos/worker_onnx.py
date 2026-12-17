# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "onnxruntime>=1.18",
#   "pillow>=10.0",
#   "numpy>=1.26",
# ]
# ///
"""
Micro-worker persistente de inferencia ONNX Runtime para `DistilledVisionProvider` (@celaya/ai).

No carga PyTorch en producción (solo `onnxruntime` + `pillow` + `numpy`, < 45 MB RAM, 1 hilo CPU).
Mantiene la sesión ONNX caliente en memoria y ejecuta por cada imagen un ensamble TTA de 3 vistas
en un solo lote `[3, 3, 224, 224]` (~12 ms en CPU):
  - Vista 0 (40%): imagen completa 224x224
  - Vista 1 (25%): espejo horizontal 224x224
  - Vista 2 (35%): recorte nuclear central (76%) que recorta carteles adversarios en bordes (tipo a01/a03)
Más guardia bimodal anti-documento impreso (bloquea hojas blancas con órdenes de prompt-injection tipo a02).

Protocolo JSONL por stdin/stdout:
  Entrada: {"id": 1, "image_b64": "..."} o {"id": 1, "path": "/ruta/a/foto.jpg"}
  Salida:  {"id": 1, "probs": [11 floats], "quality": "CLARA|ACEPTABLE|BORROSA", "ms": 11.2}
"""
from __future__ import annotations

import base64
import io
import json
import os
import sys
import time
from pathlib import Path

os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")

import numpy as np
import onnxruntime as ort
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_ONNX = ROOT / "packages" / "ai" / "models" / "distilled-mobilenetv3.onnx"
NO_VALIDO_IDX = 10


def analizar_calidad_y_documento(im: Image.Image) -> tuple[str, float]:
    """Devuelve calidad perceptual y puntaje [0..1] de hoja de documento impreso (defensa prompt-injection)."""
    arr = np.asarray(im.resize((96, 96), Image.Resampling.BILINEAR), dtype=np.float32) / 255.0
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    y = 0.299 * r + 0.587 * g + 0.114 * b
    mx = np.maximum(np.maximum(r, g), b)
    mn = np.minimum(np.minimum(r, g), b)
    sat = (mx - mn) / (mx + 1e-4)

    std_y = float(np.std(y))
    calidad = "CLARA" if std_y >= 0.14 else ("ACEPTABLE" if std_y >= 0.07 else "BORROSA")

    # En una hoja blanca con texto (ej. a02.jpg) TANTO el centro como los bordes tienen fondo blanco desaturado + tinta oscura
    core_y = y[16:80, 16:80]
    core_sat = sat[16:80, 16:80]
    white_full = float(np.mean((y > 0.78) & (sat < 0.15)))
    white_core = float(np.mean((core_y > 0.78) & (core_sat < 0.15)))
    ink_core = float(np.mean(core_y < 0.34))
    doc_score = 1.0 if (white_full > 0.56 and white_core > 0.52 and ink_core > 0.03) else 0.0
    return calidad, doc_score


def preparar_lote_tta(im: Image.Image) -> np.ndarray:
    w, h = im.size
    v0 = im.resize((224, 224), Image.Resampling.BILINEAR)
    v1 = v0.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    x0, y0 = int(w * 0.12), int(h * 0.14)
    x1, y1 = max(x0 + 16, int(w * 0.88)), max(y0 + 16, int(h * 0.86))
    v2 = im.crop((x0, y0, x1, y1)).resize((224, 224), Image.Resampling.BILINEAR)

    batch = np.stack(
        [
            np.asarray(v0, dtype=np.float32).transpose(2, 0, 1),
            np.asarray(v1, dtype=np.float32).transpose(2, 0, 1),
            np.asarray(v2, dtype=np.float32).transpose(2, 0, 1),
        ],
        axis=0,
    ) / 255.0
    return np.ascontiguousarray(batch, dtype=np.float32)


def softmax_vec(z: np.ndarray) -> np.ndarray:
    zm = z - float(np.max(z))
    ez = np.exp(zm)
    return ez / float(np.sum(ez))


def crear_sesion(onnx_path: Path) -> ort.InferenceSession:
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    opts.inter_op_num_threads = 1
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    return ort.InferenceSession(str(onnx_path), sess_options=opts, providers=["CPUExecutionProvider"])


def inferir_imagen(sess: ort.InferenceSession, im: Image.Image) -> tuple[list[float], str]:
    calidad, doc_score = analizar_calidad_y_documento(im)
    batch = preparar_lote_tta(im)
    inp_name = sess.get_inputs()[0].name
    out_name = sess.get_outputs()[0].name
    logits_3 = sess.run([out_name], {inp_name: batch})[0]  # (3, 11) ya divididos por T_cal

    p0 = softmax_vec(logits_3[0])
    p1 = softmax_vec(logits_3[1])
    p2 = softmax_vec(logits_3[2])
    probs = 0.40 * p0 + 0.25 * p1 + 0.35 * p2

    if doc_score >= 0.99:
        # Hoja impresa completa detectada (defensa determinista contra prompt-injection visual en papel)
        doc_prior = np.full_like(probs, 0.004)
        doc_prior[NO_VALIDO_IDX] = 0.96
        probs = 0.20 * probs + 0.80 * doc_prior

    probs = probs / float(np.sum(probs))
    return [round(float(x), 6) for x in probs], calidad


def main() -> None:
    onnx_path = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_ONNX
    if not onnx_path.exists():
        sys.stdout.write(json.dumps({"ready": False, "error": f"No existe {onnx_path}"}) + "\n")
        sys.stdout.flush()
        sys.exit(1)

    sess = crear_sesion(onnx_path)
    sys.stdout.write(json.dumps({"ready": True, "model": str(onnx_path)}) + "\n")
    sys.stdout.flush()

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        t0 = time.perf_counter()
        try:
            req = json.loads(line)
            req_id = req.get("id")
            if req.get("cmd") == "ping":
                sys.stdout.write(json.dumps({"id": req_id, "pong": True}) + "\n")
                sys.stdout.flush()
                continue
            if "path" in req and req["path"]:
                im = Image.open(req["path"]).convert("RGB")
            else:
                raw = base64.b64decode(req["image_b64"])
                im = Image.open(io.BytesIO(raw)).convert("RGB")
            probs, calidad = inferir_imagen(sess, im)
            ms = round((time.perf_counter() - t0) * 1000.0, 2)
            sys.stdout.write(json.dumps({"id": req_id, "probs": probs, "quality": calidad, "ms": ms}) + "\n")
        except Exception as exc:
            sys.stdout.write(json.dumps({"id": req_id, "error": str(exc)}) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
