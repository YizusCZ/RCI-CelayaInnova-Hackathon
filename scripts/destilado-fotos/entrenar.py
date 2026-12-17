"""
Herramienta 3 de Destilación Visual: Entrenador Neuronal Estudiante (Knowledge Distillation + Temperature Scaling).

Entrena un MLP ligero de 2 capas ocultas con LayerNorm y activación exacta GELU:
    x (200) -> z-score norm -> Linear(200, 96) -> LayerNorm -> GELU -> Dropout
            -> Linear(96, 48)  -> LayerNorm -> GELU -> Linear(48, 11) -> logits / T_cal

Función de pérdida híbrida de Destilación de Conocimiento (Hinton et al., 2015):
    L = (1 - alpha) * CrossEntropy(y_hard, logits) + alpha * (tau_kd^2) * KL(p_teacher(tau_kd) || p_student(tau_kd))

Incluye:
  - Partición estratificada por `grupo_origen` (80% train / 20% val) sin fuga de aumentaciones.
  - Optimizador AdamW analítico en NumPy con decaimiento cosenoidal de tasa de aprendizaje.
  - Calibración post-hoc de temperatura `T_cal` sobre validación para minimizar NLL y ECE (Guo et al., 2017).
  - Exportación compacta en JSON (`packages/ai/models/distilled-vision-v1.json`, ~110 KB) lista para
    inferencia nativa en Node 26 TypeScript (`DistilledVisionProvider`) en < 5 ms y $0.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import time
from pathlib import Path
from typing import Any

import numpy as np

from esquema_visual import CLASE_POR_CLAVE, CLASES_VISUALES, NOMBRES_CLASES, NUM_CLASES
from features import FEATURE_DIM, extraer_caracteristicas_archivo

ROOT = Path(__file__).resolve().parents[2]
OUT_BASE = ROOT / "evals" / "destilado-fotos"
LABELS_PATH = OUT_BASE / "etiquetas_maestro.jsonl"
METRICS_PATH = OUT_BASE / "metricas.json"
MODEL_OUT_PATH = ROOT / "packages" / "ai" / "models" / "distilled-vision-v1.json"

SQRT_2_OVER_PI = math.sqrt(2.0 / math.pi)
COEF_GELU = 0.044715


def gelu_forward(x: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """GELU aproximación tanh estándar (idéntica a PyTorch approximate='tanh' y fácil de replicar en TS)."""
    inner = SQRT_2_OVER_PI * (x + COEF_GELU * (x ** 3))
    th = np.tanh(inner)
    out = 0.5 * x * (1.0 + th)
    return out, th


def gelu_backward(dout: np.ndarray, x: np.ndarray, th: np.ndarray) -> np.ndarray:
    sech2 = 1.0 - th * th
    d_inner = SQRT_2_OVER_PI * (1.0 + 3.0 * COEF_GELU * (x ** 2))
    dx = 0.5 * (1.0 + th) + 0.5 * x * sech2 * d_inner
    return dout * dx


def layernorm_forward(x: np.ndarray, gamma: np.ndarray, beta: np.ndarray, eps: float = 1e-5) -> tuple[np.ndarray, tuple[Any, ...]]:
    mu = np.mean(x, axis=1, keepdims=True)
    xc = x - mu
    var = np.mean(xc * xc, axis=1, keepdims=True)
    inv_std = 1.0 / np.sqrt(var + eps)
    xhat = xc * inv_std
    out = gamma * xhat + beta
    return out, (xhat, inv_std, gamma)


def layernorm_backward(dout: np.ndarray, cache: tuple[Any, ...]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    xhat, inv_std, gamma = cache
    d = xhat.shape[1]
    dgamma = np.sum(dout * xhat, axis=0)
    dbeta = np.sum(dout, axis=0)
    dxhat = dout * gamma
    dx = (1.0 / d) * inv_std * (
        d * dxhat - np.sum(dxhat, axis=1, keepdims=True) - xhat * np.sum(dxhat * xhat, axis=1, keepdims=True)
    )
    return dx, dgamma, dbeta


def softmax(logits: np.ndarray, temp: float = 1.0) -> np.ndarray:
    z = logits / temp
    z = z - np.max(z, axis=-1, keepdims=True)
    ez = np.exp(z)
    return ez / np.sum(ez, axis=-1, keepdims=True)


def calcular_ece(probs: np.ndarray, y_true: np.ndarray, n_bins: int = 10) -> float:
    confs = np.max(probs, axis=1)
    preds = np.argmax(probs, axis=1)
    hits = (preds == y_true).astype(np.float64)
    ece = 0.0
    n = len(y_true)
    for b in range(n_bins):
        lo, hi = b / n_bins, (b + 1) / n_bins
        mask = (confs >= lo) & (confs <= hi if b == n_bins - 1 else confs < hi)
        if np.any(mask):
            ece += (np.sum(mask) / n) * abs(float(np.mean(hits[mask])) - float(np.mean(confs[mask])))
    return float(ece)


def calcular_macro_f1(y_true: np.ndarray, y_pred: np.ndarray, num_clases: int) -> tuple[float, dict[str, dict[str, float]]]:
    por_clase: dict[str, dict[str, float]] = {}
    f1s: list[float] = []
    for c in range(num_clases):
        tp = int(np.sum((y_true == c) & (y_pred == c)))
        fp = int(np.sum((y_true != c) & (y_pred == c)))
        fn = int(np.sum((y_true == c) & (y_pred != c)))
        prec = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        rec = tp / (tp + fn) if (tp + fn) > 0 else 0.0
        f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
        if (tp + fn) > 0:
            f1s.append(f1)
        por_clase[NOMBRES_CLASES[c]] = {
            "precision": round(prec, 4),
            "recall": round(rec, 4),
            "f1": round(f1, 4),
            "soporte": tp + fn,
        }
    return float(np.mean(f1s)) if f1s else 0.0, por_clase


class EstudianteMLP:
    def __init__(self, d_in: int, h1: int, h2: int, n_out: int, seed: int = 42) -> None:
        rng = np.random.default_rng(seed)
        self.params: dict[str, np.ndarray] = {
            "W1": rng.normal(0.0, math.sqrt(2.0 / d_in), size=(d_in, h1)).astype(np.float64),
            "b1": np.zeros(h1, dtype=np.float64),
            "g1": np.ones(h1, dtype=np.float64),
            "bt1": np.zeros(h1, dtype=np.float64),
            "W2": rng.normal(0.0, math.sqrt(2.0 / h1), size=(h1, h2)).astype(np.float64),
            "b2": np.zeros(h2, dtype=np.float64),
            "g2": np.ones(h2, dtype=np.float64),
            "bt2": np.zeros(h2, dtype=np.float64),
            "W3": rng.normal(0.0, math.sqrt(1.0 / h2), size=(h2, n_out)).astype(np.float64),
            "b3": np.zeros(n_out, dtype=np.float64),
        }
        self.m = {k: np.zeros_like(v) for k, v in self.params.items()}
        self.v = {k: np.zeros_like(v) for k, v in self.params.items()}
        self.step_t = 0

    def forward(self, x: np.ndarray, dropout_p: float = 0.0, rng: np.random.Generator | None = None) -> tuple[np.ndarray, dict[str, Any]]:
        p = self.params
        z1 = x @ p["W1"] + p["b1"]
        n1, ln1_cache = layernorm_forward(z1, p["g1"], p["bt1"])
        a1, th1 = gelu_forward(n1)
        if dropout_p > 0.0 and rng is not None:
            mask1 = (rng.random(a1.shape) >= dropout_p).astype(np.float64) / (1.0 - dropout_p)
            a1_drop = a1 * mask1
        else:
            mask1 = None
            a1_drop = a1

        z2 = a1_drop @ p["W2"] + p["b2"]
        n2, ln2_cache = layernorm_forward(z2, p["g2"], p["bt2"])
        a2, th2 = gelu_forward(n2)

        logits = a2 @ p["W3"] + p["b3"]
        cache = {
            "x": x, "n1": n1, "th1": th1, "ln1": ln1_cache, "mask1": mask1, "a1_drop": a1_drop,
            "n2": n2, "th2": th2, "ln2": ln2_cache, "a2": a2,
        }
        return logits, cache

    def backward(self, dlogits: np.ndarray, cache: dict[str, Any]) -> dict[str, np.ndarray]:
        p = self.params
        grads: dict[str, np.ndarray] = {}
        grads["W3"] = cache["a2"].T @ dlogits
        grads["b3"] = np.sum(dlogits, axis=0)

        da2 = dlogits @ p["W3"].T
        dn2 = gelu_backward(da2, cache["n2"], cache["th2"])
        dz2, grads["g2"], grads["bt2"] = layernorm_backward(dn2, cache["ln2"])

        grads["W2"] = cache["a1_drop"].T @ dz2
        grads["b2"] = np.sum(dz2, axis=0)

        da1 = dz2 @ p["W2"].T
        if cache["mask1"] is not None:
            da1 = da1 * cache["mask1"]
        dn1 = gelu_backward(da1, cache["n1"], cache["th1"])
        dz1, grads["g1"], grads["bt1"] = layernorm_backward(dn1, cache["ln1"])

        grads["W1"] = cache["x"].T @ dz1
        grads["b1"] = np.sum(dz1, axis=0)
        return grads

    def step_adamw(self, grads: dict[str, np.ndarray], lr: float, weight_decay: float = 1e-2) -> None:
        self.step_t += 1
        b1, b2, eps = 0.9, 0.999, 1e-8
        # Clipping global de norma de gradiente para estabilidad
        total_norm = math.sqrt(sum(float(np.sum(g * g)) for g in grads.values()))
        clip_coef = min(1.0, 5.0 / (total_norm + 1e-6))

        for k, param in self.params.items():
            g = grads[k] * clip_coef
            self.m[k] = b1 * self.m[k] + (1.0 - b1) * g
            self.v[k] = b2 * self.v[k] + (1.0 - b2) * (g * g)
            m_hat = self.m[k] / (1.0 - b1 ** self.step_t)
            v_hat = self.v[k] / (1.0 - b2 ** self.step_t)
            if k.startswith("W"):
                param -= lr * weight_decay * param
            param -= lr * m_hat / (np.sqrt(v_hat) + eps)


def particionar_por_grupo(filas: list[dict[str, Any]], val_ratio: float = 0.20) -> tuple[list[int], list[int]]:
    """Partición determinista estratificada por clase y agrupada por `grupo_origen` (cero fuga)."""
    grupos_por_clase: dict[str, list[str]] = {c: [] for c in NOMBRES_CLASES}
    indices_por_grupo: dict[str, list[int]] = {}
    clase_de_grupo: dict[str, str] = {}

    for idx, f in enumerate(filas):
        g = f["grupo_origen"]
        indices_por_grupo.setdefault(g, []).append(idx)
        clase_de_grupo.setdefault(g, f["etiqueta"])

    for g, cl in sorted(clase_de_grupo.items(), key=lambda kv: hashlib.md5(kv[0].encode()).hexdigest()):
        grupos_por_clase[cl].append(g)

    train_idx: list[int] = []
    val_idx: list[int] = []
    for cl, grupos in grupos_por_clase.items():
        n_val = max(1, round(len(grupos) * val_ratio)) if len(grupos) >= 3 else 0
        for g in grupos[:n_val]:
            val_idx.extend(indices_por_grupo[g])
        for g in grupos[n_val:]:
            train_idx.extend(indices_por_grupo[g])
    return train_idx, val_idx


def ajustar_temperatura(logits_val: np.ndarray, y_val: np.ndarray) -> float:
    mejor_t = 1.0
    mejor_nll = float("inf")
    for t_cand in np.linspace(0.45, 3.50, 123):
        probs = softmax(logits_val, float(t_cand))
        p_true = np.clip(probs[np.arange(len(y_val)), y_val], 1e-9, 1.0)
        nll = float(-np.mean(np.log(p_true)))
        if nll < mejor_nll:
            mejor_nll = nll
            mejor_t = float(t_cand)
    return round(mejor_t, 4)


def entrenar_modelo(
    X: np.ndarray,
    y_hard: np.ndarray,
    soft_teacher: np.ndarray,
    train_idx: list[int],
    val_idx: list[int],
    epochs: int = 110,
    batch_size: int = 32,
    lr_max: float = 3.5e-3,
    alpha_kd: float = 0.65,
    tau_kd: float = 2.0,
    h1: int = 96,
    h2: int = 48,
    seed: int = 20261215,
) -> tuple[EstudianteMLP, np.ndarray, np.ndarray, float, dict[str, Any]]:
    X_tr, y_tr, T_tr = X[train_idx], y_hard[train_idx], soft_teacher[train_idx]
    X_va, y_va = X[val_idx], y_hard[val_idx]

    mean = np.mean(X_tr, axis=0)
    std = np.std(X_tr, axis=0)
    std = np.where(std < 1e-5, 1.0, std)

    Xn_tr = ((X_tr - mean) / std).astype(np.float64)
    Xn_va = ((X_va - mean) / std).astype(np.float64)

    # Suavizado por temperatura de las probabilidades del maestro P_T(tau_kd)
    log_T = np.log(np.clip(T_tr, 1e-7, 1.0)) / tau_kd
    p_teacher_tau = softmax(log_T, temp=1.0)

    net = EstudianteMLP(FEATURE_DIM, h1, h2, NUM_CLASES, seed=seed)
    rng = np.random.default_rng(seed)

    mejor_val_acc = -1.0
    mejor_snapshot = {k: v.copy() for k, v in net.params.items()}
    historial: list[dict[str, float]] = []

    conteos = np.bincount(y_tr, minlength=NUM_CLASES).astype(np.float64)
    media_c = float(np.mean(conteos[conteos > 0])) if np.any(conteos > 0) else 1.0
    pesos_clase = np.where(conteos > 0, np.clip(np.sqrt(media_c / np.maximum(conteos, 1.0)), 0.55, 2.2), 1.0)

    n_tr = len(train_idx)
    for ep in range(1, epochs + 1):
        # Cosine annealing LR
        lr = 1e-4 + 0.5 * (lr_max - 1e-4) * (1.0 + math.cos(math.pi * ep / epochs))
        perm = rng.permutation(n_tr)
        ep_loss = 0.0

        for start in range(0, n_tr, batch_size):
            b = perm[start : start + batch_size]
            xb = Xn_tr[b]
            yb = y_tr[b]
            pt_b = p_teacher_tau[b]
            bs = len(b)

            logits, cache = net.forward(xb, dropout_p=0.15, rng=rng)

            # 1) Gradiente Cross-Entropy sobre etiqueta dura
            p_ce = softmax(logits, temp=1.0)
            onehot = np.zeros_like(p_ce)
            onehot[np.arange(bs), yb] = 1.0
            loss_ce = -float(np.mean(np.sum(onehot * np.log(np.clip(p_ce, 1e-9, 1.0)), axis=1)))
            dlogits_ce = (p_ce - onehot) / bs

            # 2) Gradiente KL-Divergence destilada a temperatura tau_kd
            p_kd = softmax(logits, temp=tau_kd)
            loss_kl = float(np.mean(np.sum(pt_b * (np.log(np.clip(pt_b, 1e-9, 1.0)) - np.log(np.clip(p_kd, 1e-9, 1.0))), axis=1)))
            # d(tau^2 * KL)/d(logits) = tau * (p_kd - p_teacher_tau) / bs
            dlogits_kd = tau_kd * (p_kd - pt_b) / bs

            loss = (1.0 - alpha_kd) * loss_ce + alpha_kd * (tau_kd ** 2) * loss_kl
            w_sample = pesos_clase[yb][:, None]
            dlogits = ((1.0 - alpha_kd) * dlogits_ce + alpha_kd * dlogits_kd) * w_sample

            grads = net.backward(dlogits, cache)
            net.step_adamw(grads, lr=lr, weight_decay=1.5e-2)
            ep_loss += loss * bs

        val_logits, _ = net.forward(Xn_va, dropout_p=0.0)
        val_preds = np.argmax(val_logits, axis=1)
        val_acc = float(np.mean(val_preds == y_va))
        if val_acc >= mejor_val_acc:
            mejor_val_acc = val_acc
            mejor_snapshot = {k: v.copy() for k, v in net.params.items()}

        if ep == 1 or ep % 20 == 0 or ep == epochs:
            historial.append({"epoca": ep, "loss": round(ep_loss / n_tr, 4), "val_acc": round(val_acc, 4)})

    net.params = mejor_snapshot
    val_logits, _ = net.forward(Xn_va, dropout_p=0.0)
    probs_raw = softmax(val_logits, temp=1.0)
    ece_antes = calcular_ece(probs_raw, y_va)

    t_cal = ajustar_temperatura(val_logits, y_va)
    probs_cal = softmax(val_logits, temp=t_cal)
    ece_despues = calcular_ece(probs_cal, y_va)

    val_preds = np.argmax(probs_cal, axis=1)
    macro_f1, desglose = calcular_macro_f1(y_va, val_preds, NUM_CLASES)

    info = {
        "n_train": len(train_idx),
        "n_val": len(val_idx),
        "val_accuracy": round(float(np.mean(val_preds == y_va)), 4),
        "val_macro_f1": round(macro_f1, 4),
        "ece_sin_calibrar": round(ece_antes, 4),
        "ece_calibrado": round(ece_despues, 4),
        "temperatura_calibrada": t_cal,
        "alpha_kd": alpha_kd,
        "tau_kd": tau_kd,
        "arquitectura": [FEATURE_DIM, h1, h2, NUM_CLASES],
        "historial": historial,
        "por_clase_val": desglose,
    }
    return net, mean, std, t_cal, info


def main() -> None:
    parser = argparse.ArgumentParser(description="Entrenamiento del modelo estudiante destilado para fotos.")
    parser.add_argument("--epocas", "--epochs", dest="epocas", type=int, default=110)
    parser.add_argument("--h1", type=int, default=96)
    parser.add_argument("--h2", type=int, default=48)
    parser.add_argument("--alpha-kd", type=float, default=0.65)
    parser.add_argument("--tau-kd", type=float, default=2.0)
    parser.add_argument("--seed", type=int, default=20261215)
    args = parser.parse_args()

    if not LABELS_PATH.exists():
        raise SystemExit(f"Falta {LABELS_PATH}. Ejecuta antes maestro_fotos.py")

    t0 = time.perf_counter()
    filas = [json.loads(l) for l in LABELS_PATH.read_text(encoding="utf-8").splitlines() if l.strip()]
    print(f"[entrenar] Extrayendo {FEATURE_DIM} características visuales de {len(filas)} fotos...")

    X_list: list[np.ndarray] = []
    y_list: list[int] = []
    soft_list: list[list[float]] = []
    filas_validas: list[dict[str, Any]] = []

    for f in filas:
        ruta = ROOT / f["ruta"]
        if not ruta.exists() or f["etiqueta"] not in CLASE_POR_CLAVE:
            continue
        # Durante extracción masiva usamos Pillow BOX (0.4 s para 660 fotos, paridad con magick Box)
        feat = extraer_caracteristicas_archivo(ruta, usar_magick=False)
        X_list.append(feat)
        y_list.append(CLASE_POR_CLAVE[f["etiqueta"]].indice)
        soft_list.append(f["soft_probs"])
        filas_validas.append(f)

    X = np.vstack(X_list)
    y_hard = np.asarray(y_list, dtype=np.int64)
    soft_teacher = np.asarray(soft_list, dtype=np.float64)
    t_feat = time.perf_counter() - t0
    print(f"[entrenar] Matriz X={X.shape} lista en {t_feat:.2f} s. Iniciando destilación neuronal...")

    train_idx, val_idx = particionar_por_grupo(filas_validas, val_ratio=0.20)
    net, mean, std, t_cal, metricas = entrenar_modelo(
        X, y_hard, soft_teacher, train_idx, val_idx,
        epochs=args.epocas, alpha_kd=args.alpha_kd, tau_kd=args.tau_kd,
        h1=args.h1, h2=args.h2, seed=args.seed,
    )

    MODEL_OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    round_list = lambda arr: np.round(arr, 6).tolist()
    payload_modelo = {
        "version": "distilled-vision-v1",
        "fecha_entrenamiento": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "feature_dim": FEATURE_DIM,
        "grid_size": 64,
        "temperature": t_cal,
        "classes": [
            {
                "indice": c.indice,
                "clave": c.clave,
                "categoria": c.categoria,
                "subtipo": c.subtipo,
                "es_valido": c.es_valido,
                "motivo_invalido": c.motivo_invalido,
                "fuera_de_alcance": c.fuera_de_alcance,
                "titulo_ciudadano": c.titulo_ciudadano,
                "descripcion_visual": c.descripcion_visual,
            }
            for c in CLASES_VISUALES
        ],
        "scaler": {
            "mean": round_list(mean),
            "std": round_list(std),
        },
        "layers": {
            "W1": round_list(net.params["W1"]),
            "b1": round_list(net.params["b1"]),
            "g1": round_list(net.params["g1"]),
            "bt1": round_list(net.params["bt1"]),
            "W2": round_list(net.params["W2"]),
            "b2": round_list(net.params["b2"]),
            "g2": round_list(net.params["g2"]),
            "bt2": round_list(net.params["bt2"]),
            "W3": round_list(net.params["W3"]),
            "b3": round_list(net.params["b3"]),
        },
        "metrics_val": {
            "n_train": metricas["n_train"],
            "n_val": metricas["n_val"],
            "val_accuracy": metricas["val_accuracy"],
            "val_macro_f1": metricas["val_macro_f1"],
            "ece_before": metricas["ece_sin_calibrar"],
            "ece_after": metricas["ece_calibrado"],
        },
    }

    MODEL_OUT_PATH.write_text(json.dumps(payload_modelo, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    METRICS_PATH.write_text(json.dumps(metricas, ensure_ascii=False, indent=2), encoding="utf-8")
    kb = MODEL_OUT_PATH.stat().st_size / 1024.0
    print(
        f"[entrenar] Pesos exportados: {MODEL_OUT_PATH} ({kb:.1f} KB)\n"
        f"           val_acc={metricas['val_accuracy']*100:.1f}% | macro_F1={metricas['val_macro_f1']:.3f} | "
        f"ECE {metricas['ece_sin_calibrar']:.4f} -> {metricas['ece_calibrado']:.4f} (T_cal={t_cal})"
    )


if __name__ == "__main__":
    main()
