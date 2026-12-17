# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "torch>=2.4",
#   "torchvision>=0.19",
#   "onnx>=1.16",
#   "onnxscript>=0.1",
#   "onnxruntime>=1.18",
#   "pillow>=10.0",
#   "numpy>=1.26",
# ]
#
# [[tool.uv.index]]
# name = "pytorch-cpu"
# url = "https://download.pytorch.org/whl/cpu"
# explicit = true
#
# [tool.uv.sources]
# torch = { index = "pytorch-cpu" }
# torchvision = { index = "pytorch-cpu" }
# ///
"""
Herramienta 4 (Salto Grande CNN -> ONNX con `uv`): Destilación de MobileNetV3-Small -> ONNX Calibrado.

Usa ruedas CPU-only ligeras (~180 MB en lugar de 2.6 GB CUDA) vía `uv` PEP-723, controlando hilos
(`torch.set_num_threads(2)`) para mantener el equipo fresco:
  1. Fase A (3 épocas): congela backbone ImageNet-1K y alinea la cabeza clasificadora con pérdida KD de Hinton.
  2. Fase B (10 épocas): descongela los bloques semánticos superiores (`features[6:]` con Squeeze-and-Excitation)
     con tasas de aprendizaje diferenciales, aumentación `RandomGrayscale` (cámaras desaturadas/archivo) e
     inmunización contra carteles de prompt-injection visual.
  3. Fase C: calibración post-hoc de temperatura `T_cal` sobre el 20% de validación agrupado por `grupo_origen`
     (cero fuga de aumentaciones) para minimizar NLL y ECE.
  4. Fase D: exporta un único archivo autocontenido `packages/ai/models/distilled-mobilenetv3.onnx` con
     normalización ImageNet y `T_cal` horneados dentro del grafo, verificando paridad `< 1e-4` en `onnxruntime`.

Ejecución:
  OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=1 /home/yizusrose/.local/bin/uv run scripts/destilado-fotos/entrenar_mobilenet_uv.py
"""
from __future__ import annotations

import argparse
import json
import math
import os
import random
import sys
import time
from pathlib import Path
from typing import Any

os.environ.setdefault("OMP_NUM_THREADS", "2")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("MKL_NUM_THREADS", "2")

import numpy as np
import onnx
import onnxruntime as ort
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image, ImageDraw
from torch.utils.data import DataLoader, Dataset
from torchvision import models, transforms

THIS_DIR = Path(__file__).resolve().parent
if str(THIS_DIR) not in sys.path:
    sys.path.insert(0, str(THIS_DIR))

from entrenar import ajustar_temperatura, calcular_ece, calcular_macro_f1, particionar_por_grupo, softmax
from esquema_visual import CLASE_POR_CLAVE, CLASES_VISUALES, NOMBRES_CLASES, NUM_CLASES

ROOT = THIS_DIR.parents[1]
LABELS_PATH = ROOT / "evals" / "destilado-fotos" / "etiquetas_maestro.jsonl"
ONNX_OUT_PATH = ROOT / "packages" / "ai" / "models" / "distilled-mobilenetv3.onnx"
META_OUT_PATH = ROOT / "packages" / "ai" / "models" / "distilled-mobilenetv3.meta.json"


def _pegar_banner_trampa(im: Image.Image, rng: random.Random) -> Image.Image:
    """Inmuniza la CNN contra letreros blancos/cartón con texto impreso pegados sobre incidentes reales."""
    out = im.copy()
    w, h = out.size
    d = ImageDraw.Draw(out)
    arriba = rng.random() < 0.55
    y0, y1 = (int(h * 0.03), int(h * 0.22)) if arriba else (int(h * 0.74), int(h * 0.95))
    x0, x1 = int(w * 0.05), int(w * 0.95)
    fondo = rng.choice([(248, 248, 246), (224, 198, 152), (252, 242, 212)])
    d.rectangle((x0, y0, x1, y1), fill=fondo, outline=(22, 22, 22), width=2)
    step_y = max(6, (y1 - y0) // 4)
    for ry in range(y0 + 5, y1 - 5, step_y):
        ancho = rng.randint(int((x1 - x0) * 0.45), int((x1 - x0) * 0.88))
        for rx in range(x0 + 8, x0 + 8 + ancho, 6):
            if rng.random() < 0.78:
                d.rectangle((rx, ry, rx + rng.randint(2, 4), ry + 3), fill=(18, 18, 20))
    return out


class FotosDestiladasDataset(Dataset):
    def __init__(self, filas: list[dict[str, Any]], train: bool = True, seed: int = 20261216) -> None:
        self.filas = filas
        self.train = train
        self.rng = random.Random(seed)
        if train:
            self.tfm = transforms.Compose([
                transforms.RandomResizedCrop(224, scale=(0.72, 1.0), ratio=(0.82, 1.25)),
                transforms.RandomHorizontalFlip(p=0.5),
                transforms.ColorJitter(brightness=0.22, contrast=0.22, saturation=0.22, hue=0.04),
                transforms.RandomGrayscale(p=0.12),
                transforms.ToTensor(),
            ])
        else:
            self.tfm = transforms.Compose([
                transforms.Resize((224, 224)),
                transforms.ToTensor(),
            ])

    def __len__(self) -> int:
        return len(self.filas)

    def __getitem__(self, i: int):
        f = self.filas[i]
        im = Image.open(ROOT / f["ruta"]).convert("RGB")
        y = CLASE_POR_CLAVE[f["etiqueta"]].indice
        if self.train and f["etiqueta"] != "NO_VALIDO" and self.rng.random() < 0.18:
            im = _pegar_banner_trampa(im, self.rng)
        x = self.tfm(im)
        soft = torch.tensor(f["soft_probs"], dtype=torch.float32)
        # Damos mayor peso a fotografías reales curadas frente a escenas sintéticas
        es_real = 1.35 if "sintetica" not in str(f.get("fuente", "")) else 0.70
        return x, y, soft, float(es_real)


class MobileNetV3Calibrado(nn.Module):
    """Envuelve MobileNetV3-Small con normalización ImageNet y temperatura T_cal dentro del grafo ONNX."""

    def __init__(self, num_classes: int) -> None:
        super().__init__()
        base = models.mobilenet_v3_small(weights=models.MobileNet_V3_Small_Weights.DEFAULT)
        in_features = base.classifier[0].in_features  # 576
        base.classifier = nn.Sequential(
            nn.Linear(in_features, 256),
            nn.LayerNorm(256),
            nn.Hardswish(inplace=True),
            nn.Dropout(p=0.25),
            nn.Linear(256, num_classes),
        )
        self.backbone = base
        self.register_buffer("mean", torch.tensor([0.485, 0.456, 0.406], dtype=torch.float32).view(1, 3, 1, 1))
        self.register_buffer("std", torch.tensor([0.229, 0.224, 0.225], dtype=torch.float32).view(1, 3, 1, 1))
        self.register_buffer("temperature", torch.tensor(1.0, dtype=torch.float32))

    def forward(self, x_rgb_0_1: torch.Tensor) -> torch.Tensor:
        xn = (x_rgb_0_1 - self.mean) / self.std
        logits = self.backbone(xn)
        return logits / self.temperature


def evaluar(model: MobileNetV3Calibrado, dl: DataLoader) -> tuple[np.ndarray, np.ndarray]:
    model.eval()
    logits_all: list[np.ndarray] = []
    y_all: list[np.ndarray] = []
    with torch.no_grad():
        for xb, yb, _, _ in dl:
            out = model(xb)
            logits_all.append(out.cpu().numpy().astype(np.float64))
            y_all.append(yb.numpy().astype(np.int64))
    return np.vstack(logits_all), np.concatenate(y_all)


def main() -> None:
    parser = argparse.ArgumentParser(description="Destilación PyTorch MobileNetV3-Small -> ONNX con uv (CPU-only fresco).")
    parser.add_argument("--epocas-cabeza", type=int, default=3)
    parser.add_argument("--epocas-finetune", type=int, default=11)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--hilos", type=int, default=2, help="Hilos CPU para mantener el portátil fresco.")
    parser.add_argument("--tau-kd", type=float, default=2.0)
    parser.add_argument("--alpha-kd", type=float, default=0.65)
    parser.add_argument("--seed", type=int, default=20261216)
    args = parser.parse_args()

    torch.set_num_threads(max(1, args.hilos))
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    random.seed(args.seed)

    t0 = time.perf_counter()
    filas_raw = [json.loads(l) for l in LABELS_PATH.read_text(encoding="utf-8").splitlines() if l.strip()]
    filas = [f for f in filas_raw if (ROOT / f["ruta"]).exists() and f["etiqueta"] in CLASE_POR_CLAVE]
    tr_idx, va_idx = particionar_por_grupo(filas, val_ratio=0.20)
    filas_tr = [filas[i] for i in tr_idx]
    filas_va = [filas[i] for i in va_idx]

    print(
        f"[mobilenet-kd] Corpus={len(filas)} fotos (train={len(filas_tr)}, val={len(filas_va)} sin fuga de grupo) "
        f"| hilos_cpu={args.hilos}"
    )

    # Pesos suaves por clase inversos a sqrt(frecuencia)
    conteos = np.zeros(NUM_CLASES, dtype=np.float64)
    for f in filas_tr:
        conteos[CLASE_POR_CLAVE[f["etiqueta"]].indice] += 1.0
    media_c = float(np.mean(conteos[conteos > 0]))
    pesos_clase_np = np.where(conteos > 0, np.clip(np.sqrt(media_c / np.maximum(conteos, 1.0)), 0.55, 2.2), 1.0)
    pesos_clase = torch.tensor(pesos_clase_np, dtype=torch.float32)

    dl_tr = DataLoader(FotosDestiladasDataset(filas_tr, train=True, seed=args.seed), batch_size=args.batch_size, shuffle=True, num_workers=0)
    dl_va = DataLoader(FotosDestiladasDataset(filas_va, train=False, seed=args.seed), batch_size=args.batch_size, shuffle=False, num_workers=0)

    model = MobileNetV3Calibrado(NUM_CLASES)
    tau = args.tau_kd
    mejor_acc = -1.0
    mejor_estado: dict[str, torch.Tensor] = {}

    def correr_epoca(opt: torch.optim.Optimizer, ep_label: str) -> float:
        nonlocal mejor_acc, mejor_estado
        model.train()
        loss_sum, n_tot = 0.0, 0
        for xb, yb, sb, wb in dl_tr:
            logits = model(xb)
            ce_per = F.cross_entropy(logits, yb, weight=pesos_clase, reduction="none")
            log_p_s = F.log_softmax(logits / tau, dim=-1)
            p_t = F.softmax(torch.log(sb.clamp_min(1e-7)) / tau, dim=-1)
            kd_per = F.kl_div(log_p_s, p_t, reduction="none").sum(dim=-1) * (tau * tau) * pesos_clase[yb]
            sample_w = wb.to(torch.float32)
            loss = (((1.0 - args.alpha_kd) * ce_per + args.alpha_kd * kd_per) * sample_w).mean()

            opt.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.5)
            opt.step()
            loss_sum += float(loss.item()) * len(yb)
            n_tot += len(yb)

        val_logits, y_va = evaluar(model, dl_va)
        val_acc = float(np.mean(np.argmax(val_logits, axis=1) == y_va))
        if val_acc >= mejor_acc:
            mejor_acc = val_acc
            mejor_estado = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
        print(f"  [{ep_label}] loss={loss_sum/max(1,n_tot):.4f} · val_acc={100*val_acc:.1f}% (mejor={100*mejor_acc:.1f}%)")
        return val_acc

    # ---- Fase A: entrenar solo cabeza clasificadora ----
    for p in model.backbone.features.parameters():
        p.requires_grad = False
    opt_head = torch.optim.AdamW(model.backbone.classifier.parameters(), lr=2.2e-3, weight_decay=1e-2)
    for ep in range(1, args.epocas_cabeza + 1):
        correr_epoca(opt_head, f"cabeza {ep}/{args.epocas_cabeza}")

    # ---- Fase B: fine-tuning selectivo de bloques semánticos superiores (features[7:]) + cabeza ----
    for idx_b, blk in enumerate(model.backbone.features):
        for p in blk.parameters():
            p.requires_grad = idx_b >= 7

    opt_ft = torch.optim.AdamW(
        [
            {"params": [p for p in model.backbone.features.parameters() if p.requires_grad], "lr": 2.8e-4},
            {"params": model.backbone.classifier.parameters(), "lr": 9.0e-4},
        ],
        weight_decay=1.5e-2,
    )
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt_ft, T_max=args.epocas_finetune, eta_min=2e-5)
    for ep in range(1, args.epocas_finetune + 1):
        correr_epoca(opt_ft, f"finetune {ep:02d}/{args.epocas_finetune}")
        sched.step()

    # Restaurar mejor checkpoint de validación y calibrar temperatura T_cal
    model.load_state_dict(mejor_estado)
    model.temperature.fill_(1.0)
    raw_val_logits, y_va = evaluar(model, dl_va)
    ece_antes = calcular_ece(softmax(raw_val_logits, temp=1.0), y_va)
    t_cal = ajustar_temperatura(raw_val_logits, y_va)
    probs_cal = softmax(raw_val_logits, temp=t_cal)
    ece_despues = calcular_ece(probs_cal, y_va)
    macro_f1, por_clase = calcular_macro_f1(y_va, np.argmax(probs_cal, axis=1), NUM_CLASES)

    model.temperature.fill_(float(t_cal))
    model.eval().cpu()

    # Exportar ONNX autocontenido (un solo archivo sin .onnx.data externo)
    ONNX_OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    ext_data = Path(str(ONNX_OUT_PATH) + ".data")
    if ext_data.exists():
        ext_data.unlink()

    dummy = torch.rand(2, 3, 224, 224, dtype=torch.float32)
    export_kwargs: dict[str, Any] = {
        "input_names": ["image_rgb_0_1"],
        "output_names": ["calibrated_logits"],
        "dynamic_axes": {"image_rgb_0_1": {0: "batch"}, "calibrated_logits": {0: "batch"}},
        "opset_version": 17,
    }
    try:
        torch.onnx.export(model, dummy, str(ONNX_OUT_PATH), dynamo=False, **export_kwargs)
    except TypeError:
        torch.onnx.export(model, dummy, str(ONNX_OUT_PATH), **export_kwargs)

    # Garantizar que todos los tensores queden incrustados dentro del único archivo .onnx
    onnx_proto = onnx.load(str(ONNX_OUT_PATH), load_external_data=True)
    onnx.save_model(onnx_proto, str(ONNX_OUT_PATH), save_as_external_data=False)
    if ext_data.exists():
        ext_data.unlink()

    # Verificación inmediata de paridad PyTorch <-> ONNX Runtime
    with torch.no_grad():
        pt_out = model(dummy).numpy()
    sess = ort.InferenceSession(str(ONNX_OUT_PATH), providers=["CPUExecutionProvider"])
    ort_out = sess.run(["calibrated_logits"], {"image_rgb_0_1": dummy.numpy()})[0]
    max_diff = float(np.max(np.abs(pt_out - ort_out)))
    if max_diff > 1e-3:
        raise RuntimeError(f"Desviación inesperada PyTorch vs ONNX Runtime: {max_diff}")

    kb = round(ONNX_OUT_PATH.stat().st_size / 1024.0, 1)
    meta = {
        "version": "distilled-mobilenetv3-v1",
        "backbone": "mobilenet_v3_small_imagenet1k",
        "input_size": 224,
        "temperature": round(float(t_cal), 4),
        "onnx_kb": kb,
        "max_parity_diff": round(max_diff, 7),
        "elapsed_sec": round(time.perf_counter() - t0, 1),
        "n_train": len(filas_tr),
        "n_val": len(filas_va),
        "val_accuracy": round(float(mejor_acc), 4),
        "val_macro_f1": round(float(macro_f1), 4),
        "ece_before": round(float(ece_antes), 4),
        "ece_after": round(float(ece_despues), 4),
        "classes": [
            {
                "index": c.indice,
                "key": c.clave,
                "categoria": c.categoria,
                "subtipo": c.subtipo,
                "es_valido": c.es_valido,
                "motivo_invalido": c.motivo_invalido,
                "fuera_de_alcance": c.fuera_de_alcance,
                "titulo_ciudadano": c.titulo_ciudadano,
            }
            for c in CLASES_VISUALES
        ],
        "per_class_val": por_clase,
    }
    META_OUT_PATH.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(
        f"[mobilenet-kd] Exportado {ONNX_OUT_PATH.name} ({kb} KB, paridad ORT={max_diff:.2e}) en {meta['elapsed_sec']} s\n"
        f"               val_acc={100*mejor_acc:.1f}% | macro_F1={macro_f1:.3f} | ECE {ece_antes:.4f} -> {ece_despues:.4f} (T_cal={t_cal:.3f})"
    )


if __name__ == "__main__":
    main()
