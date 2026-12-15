# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "torch>=2.4",
#   "torchvision>=0.19",
#   "onnx>=1.16",
#   "pillow>=10.0",
#   "numpy>=1.26",
# ]
# ///
"""
Herramienta 4 (Opcional Escala GPU/CPU con `uv`): Fine-tuning por Destilación de MobileNetV3-Small -> ONNX.

Cuando el equipo reúna miles de fotografías reales de campo en Celaya (o de Wikimedia Commons),
este script utiliza `uv` (PEP-723 inline metadata) para crear un entorno aislado automático con
PyTorch + Torchvision y destilar las probabilidades suaves (`soft_probs`) del maestro VLM en una
CNN MobileNetV3-Small exportada a ONNX (< 2.5 MB cuantizada).

Ejecución con un solo comando (requiere conexión la primera vez para que `uv` descargue ruedas):
  uv run scripts/destilado-fotos/entrenar_mobilenet_uv.py --epocas 15
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image
from torch.utils.data import DataLoader, Dataset
from torchvision import models, transforms

from esquema_visual import CLASE_POR_CLAVE, NOMBRES_CLASES, NUM_CLASES
from entrenar import particionar_por_grupo

ROOT = Path(__file__).resolve().parents[2]
LABELS_PATH = ROOT / "evals" / "destilado-fotos" / "etiquetas_maestro.jsonl"
ONNX_OUT_PATH = ROOT / "packages" / "ai" / "models" / "distilled-mobilenetv3.onnx"


class FotosDestiladasDataset(Dataset):
    def __init__(self, filas: list[dict], tfm: transforms.Compose) -> None:
        self.filas = filas
        self.tfm = tfm

    def __len__(self) -> int:
        return len(self.filas)

    def __getitem__(self, i: int):
        f = self.filas[i]
        im = Image.open(ROOT / f["ruta"]).convert("RGB")
        x = self.tfm(im)
        y = CLASE_POR_CLAVE[f["etiqueta"]].indice
        soft = torch.tensor(f["soft_probs"], dtype=torch.float32)
        return x, y, soft


def main() -> None:
    parser = argparse.ArgumentParser(description="Destilación PyTorch MobileNetV3-Small -> ONNX con uv.")
    parser.add_argument("--epocas", type=int, default=12)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--lr", type=float, default=8e-4)
    parser.add_argument("--tau-kd", type=float, default=2.0)
    parser.add_argument("--alpha-kd", type=float, default=0.7)
    args = parser.parse_args()

    filas = [
        json.loads(l)
        for l in LABELS_PATH.read_text(encoding="utf-8").splitlines()
        if l.strip() and (ROOT / json.loads(l)["ruta"]).exists()
    ]
    tr_idx, va_idx = particionar_por_grupo(filas, val_ratio=0.20)

    tfm_train = transforms.Compose([
        transforms.RandomResizedCrop(224, scale=(0.75, 1.0)),
        transforms.RandomHorizontalFlip(),
        transforms.ColorJitter(0.2, 0.2, 0.2, 0.05),
        transforms.ToTensor(),
        transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
    ])
    tfm_val = transforms.Compose([
        transforms.Resize((224, 224)),
        transforms.ToTensor(),
        transforms.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]),
    ])

    dl_tr = DataLoader(FotosDestiladasDataset([filas[i] for i in tr_idx], tfm_train), batch_size=args.batch_size, shuffle=True)
    dl_va = DataLoader(FotosDestiladasDataset([filas[i] for i in va_idx], tfm_val), batch_size=args.batch_size)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = models.mobilenet_v3_small(weights=models.MobileNet_V3_Small_Weights.DEFAULT)
    in_features = model.classifier[-1].in_features
    model.classifier[-1] = nn.Linear(in_features, NUM_CLASES)
    model.to(device)

    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-2)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epocas)
    tau = args.tau_kd

    for ep in range(1, args.epocas + 1):
        model.train()
        for xb, yb, sb in dl_tr:
            xb, yb, sb = xb.to(device), yb.to(device), sb.to(device)
            logits = model(xb)
            loss_ce = F.cross_entropy(logits, yb)
            log_p_s = F.log_softmax(logits / tau, dim=-1)
            p_t = F.softmax(torch.log(sb.clamp_min(1e-7)) / tau, dim=-1)
            loss_kd = F.kl_div(log_p_s, p_t, reduction="batchmean") * (tau * tau)
            loss = (1.0 - args.alpha_kd) * loss_ce + args.alpha_kd * loss_kd
            opt.zero_grad()
            loss.backward()
            opt.step()
        sched.step()

        model.eval()
        ok, tot = 0, 0
        with torch.no_grad():
            for xb, yb, _ in dl_va:
                preds = model(xb.to(device)).argmax(dim=-1).cpu()
                ok += int((preds == yb).sum())
                tot += len(yb)
        print(f"[mobilenet-kd] epoca {ep:02d}/{args.epocas} · val_acc={100*ok/max(1,tot):.1f}%")

    model.eval().cpu()
    ONNX_OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    dummy = torch.randn(1, 3, 224, 224)
    torch.onnx.export(
        model,
        dummy,
        str(ONNX_OUT_PATH),
        input_names=["image_224"],
        output_names=["logits"],
        dynamic_axes={"image_224": {0: "batch"}, "logits": {0: "batch"}},
        opset_version=17,
    )
    print(f"[mobilenet-kd] Exportado ONNX ({ONNX_OUT_PATH.stat().st_size/1024:.0f} KB): {ONNX_OUT_PATH}")


if __name__ == "__main__":
    main()
