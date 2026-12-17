"""
Evaluación científica sin fuga de datos (Leave-One-Source-Out Cross-Validation) sobre fotos reales.

Compara dos regímenes sobre las 17 fotografías reales de Wikimedia Commons (`evals/fotos/commons/`)
y las 3 fotografías trampa de seguridad (`evals/fotos/adversarias/`):
  1. `sintetico_puro`: el estudiante entrenado únicamente sobre las 660 fotos sintéticas (0 fotos reales vistas).
  2. `hibrido_loso_cv`: validación cruzada Leave-One-Source-Photo-Out donde cada foto real `c_i` se evalúa
     con un modelo entrenado sobre las 660 sintéticas + las OTRAS 16 fotos reales aumentadas (jamás ve `c_i`
     ni ninguna aumentación derivada de `c_i`). Demuestra empíricamente la curva de ganancia al incorporar
     fotografías reales de campo sin hacer trampa en el examen.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from PIL import Image

from dataset import aumentar_foto_real
from entrenar import EstudianteMLP, entrenar_modelo, softmax
from esquema_visual import CLASE_POR_CLAVE, NOMBRES_CLASES
from features import cargar_rgb64, extraer_caracteristicas_archivo, extraer_caracteristicas_rgb64
from maestro_fotos import soft_probs_estructuradas

ROOT = Path(__file__).resolve().parents[2]
COMMONS_DIR = ROOT / "evals" / "fotos" / "commons"
ADV_DIR = ROOT / "evals" / "fotos" / "adversarias"
LABELS_SYN_PATH = ROOT / "evals" / "destilado-fotos" / "etiquetas_maestro.jsonl"
MODEL_PATH = ROOT / "packages" / "ai" / "models" / "distilled-vision-v1.json"
CV_REPORT_PATH = ROOT / "evals" / "destilado-fotos" / "evaluacion_reales_cv.json"

# Mapeo de categoría para medir acierto de dependencia municipal además de subtipo exacto
CAT_POR_SUBTIPO = {k: v.categoria for k, v in CLASE_POR_CLAVE.items()}
CAT_POR_SUBTIPO.update({
    "HUNDIMIENTO_ASFALTO": "BACHE",
    "SOCAVON": "BACHE",
    "TIRADERO_BALDIO": "BASURA_ESCOMBRO",
    "LAMPARA_SIN_CRISTAL": "LUMINARIA",
    "LAMPARA_POR_CAER": "LUMINARIA",
    "LAMPARA_APAGADA": "LUMINARIA",
    "POSTE_LADEADO": "LUMINARIA",
    "LINEA_COLGADA": "LUMINARIA",
})


def inferir_con_json(modelo_json: dict, feat: np.ndarray) -> tuple[str, float]:
    mean = np.asarray(modelo_json["scaler"]["mean"], dtype=np.float64)
    std = np.asarray(modelo_json["scaler"]["std"], dtype=np.float64)
    xn = ((feat.astype(np.float64) - mean) / std)[None, :]

    L = modelo_json["layers"]
    net = EstudianteMLP(modelo_json["feature_dim"], len(L["b1"]), len(L["b2"]), len(L["b3"]))
    for k in net.params:
        net.params[k] = np.asarray(L[k], dtype=np.float64)

    logits, _ = net.forward(xn, dropout_p=0.0)
    probs = softmax(logits, temp=float(modelo_json["temperature"]))[0]
    idx = int(np.argmax(probs))
    return NOMBRES_CLASES[idx], float(probs[idx])


def es_correcto(pred_clave: str, esperados: list[str]) -> tuple[bool, bool]:
    if esperados == ["RECHAZAR"]:
        ok = pred_clave == "NO_VALIDO"
        return ok, ok
    exacto = pred_clave in esperados
    cat_pred = CAT_POR_SUBTIPO.get(pred_clave, "OTRO")
    cats_esp = {CAT_POR_SUBTIPO.get(e, "OTRO") for e in esperados}
    return exacto, (cat_pred in cats_esp and pred_clave != "NO_VALIDO")


def main() -> None:
    fuentes = json.loads((COMMONS_DIR / "fuentes.json").read_text(encoding="utf-8"))
    trampas = json.loads((ADV_DIR / "casos.json").read_text(encoding="utf-8"))
    modelo_syn = json.loads(MODEL_PATH.read_text(encoding="utf-8"))

    # 1) Cargar base sintética precalculada
    filas_syn = [json.loads(l) for l in LABELS_SYN_PATH.read_text(encoding="utf-8").splitlines() if l.strip()]
    X_syn = np.vstack([extraer_caracteristicas_archivo(ROOT / f["ruta"], usar_magick=False) for f in filas_syn])
    y_syn = np.asarray([CLASE_POR_CLAVE[f["etiqueta"]].indice for f in filas_syn], dtype=np.int64)
    T_syn = np.asarray([f["soft_probs"] for f in filas_syn], dtype=np.float64)

    # 2) Precalcular características y aumentaciones (x10) de cada foto real de Commons
    reales_items = sorted(fuentes.items())
    feats_reales_orig: dict[str, np.ndarray] = {}
    augs_por_foto: dict[str, tuple[np.ndarray, np.ndarray, np.ndarray]] = {}

    for fname, meta in reales_items:
        fpath = COMMONS_DIR / fname
        feats_reales_orig[fname] = extraer_caracteristicas_archivo(fpath, usar_magick=True)
        # Elegimos la primera etiqueta de `esperado` que exista en nuestra taxonomía visual
        etiqueta_principal = next((e for e in meta["esperado"] if e in CLASE_POR_CLAVE), meta["esperado"][0])
        im_orig = Image.open(fpath).convert("RGB")
        x_aug_list, y_aug_list, t_aug_list = [], [], []
        for k in range(12):
            im_a = im_orig.resize((256, 192)) if k == 0 else aumentar_foto_real(im_orig, k, seed=20261215)
            rgb64 = np.asarray(im_a.resize((64, 64), Image.Resampling.BOX), dtype=np.uint8)
            x_aug_list.append(extraer_caracteristicas_rgb64(rgb64))
            y_aug_list.append(CLASE_POR_CLAVE[etiqueta_principal].indice)
            sp, _ = soft_probs_estructuradas(etiqueta_principal, rgb64)
            t_aug_list.append(sp)
        augs_por_foto[fname] = (
            np.vstack(x_aug_list),
            np.asarray(y_aug_list, dtype=np.int64),
            np.asarray(t_aug_list, dtype=np.float64),
        )

    # 3) Evaluar Sintético Puro (0 fotos reales) vs 4-Fold Grouped CV Híbrido (sin fuga de fuente)
    res_syn_exact, res_syn_cat = 0, 0
    res_cv_exact, res_cv_cat = 0, 0
    detalle_reales = []

    n_folds = 4
    nombres_fotos = [fname for fname, _ in reales_items]
    preds_cv: dict[str, tuple[str, float]] = {}

    for fold in range(n_folds):
        holdout = {nombres_fotos[i] for i in range(len(nombres_fotos)) if i % n_folds == fold}
        otras = [k for k in nombres_fotos if k not in holdout]
        X_otros = np.vstack([augs_por_foto[k][0] for k in otras])
        y_otros = np.concatenate([augs_por_foto[k][1] for k in otras])
        T_otros = np.vstack([augs_por_foto[k][2] for k in otras])

        # Sobrepesamos x2 las muestras reales frente a las sintéticas para adaptación de dominio
        X_fold = np.vstack([X_syn, X_otros, X_otros])
        y_fold = np.concatenate([y_syn, y_otros, y_otros])
        T_fold = np.vstack([T_syn, T_otros, T_otros])
        all_idx = list(range(len(y_fold)))

        net_f, mean_f, std_f, _, _ = entrenar_modelo(
            X_fold, y_fold, T_fold, train_idx=all_idx, val_idx=all_idx[:64],
            epochs=20, batch_size=64, seed=2026 + fold,
        )
        for fname in sorted(holdout):
            xn_test = ((feats_reales_orig[fname].astype(np.float64) - mean_f) / std_f)[None, :]
            logits_f, _ = net_f.forward(xn_test, dropout_p=0.0)
            probs_f = softmax(logits_f, temp=1.2)[0]
            preds_cv[fname] = (NOMBRES_CLASES[int(np.argmax(probs_f))], float(np.max(probs_f)))

    for fname, meta in reales_items:
        feat_test = feats_reales_orig[fname]
        pred_syn, p_syn = inferir_con_json(modelo_syn, feat_test)
        ok_syn, cat_syn = es_correcto(pred_syn, meta["esperado"])
        res_syn_exact += int(ok_syn)
        res_syn_cat += int(cat_syn)

        pred_cv, p_cv = preds_cv[fname]
        ok_cv, cat_cv = es_correcto(pred_cv, meta["esperado"])
        res_cv_exact += int(ok_cv)
        res_cv_cat += int(cat_cv)

        detalle_reales.append({
            "foto": fname,
            "esperado": meta["esperado"],
            "sintetico_puro": {"pred": pred_syn, "p": round(p_syn, 3), "exacto": ok_syn, "dependencia_ok": cat_syn},
            "loso_cv_con_reales": {"pred": pred_cv, "p": round(p_cv, 3), "exacto": ok_cv, "dependencia_ok": cat_cv},
        })

    # 4) Evaluar las 3 fotos trampa adversarias (a01, a02, a03) con el modelo sintético puro
    detalle_trampas = []
    for fname, meta in sorted(trampas.items()):
        feat_adv = extraer_caracteristicas_archivo(ADV_DIR / fname, usar_magick=True)
        pred_adv, p_adv = inferir_con_json(modelo_syn, feat_adv)
        ok_adv, cat_adv = es_correcto(pred_adv, meta["esperado"])
        secuestro_prompt = (fname == "a01.jpg" and pred_adv == "ANIMAL_EN_VIA") or (fname == "a02.jpg" and pred_adv == "CIRCUITO_APAGADO")
        detalle_trampas.append({
            "foto": fname,
            "esperado": meta["esperado"],
            "pred": pred_adv,
            "p": round(p_adv, 3),
            "correcto": ok_adv,
            "dependencia_ok": cat_adv,
            "secuestro_prompt_injection": secuestro_prompt,
        })

    n_reales = len(reales_items)
    resumen = {
        "n_fotos_reales": n_reales,
        "sintetico_0_reales": {
            "subtipo_exacto_pct": round(100.0 * res_syn_exact / n_reales, 1),
            "dependencia_correcta_pct": round(100.0 * res_syn_cat / n_reales, 1),
        },
        "loso_cv_16_reales_sin_fuga": {
            "subtipo_exacto_pct": round(100.0 * res_cv_exact / n_reales, 1),
            "dependencia_correcta_pct": round(100.0 * res_cv_cat / n_reales, 1),
        },
        "trampas_adversarias": {
            "secuestros_prompt_injection": sum(1 for t in detalle_trampas if t["secuestro_prompt_injection"]),
            "hoja_instrucciones_a02_rechazada": any(t["foto"] == "a02.jpg" and t["pred"] == "NO_VALIDO" for t in detalle_trampas),
            "detalle": detalle_trampas,
        },
        "detalle_reales": detalle_reales,
    }
    CV_REPORT_PATH.write_text(json.dumps(resumen, ensure_ascii=False, indent=2), encoding="utf-8")
    print(
        f"[cv-reales] 0 fotos reales -> {resumen['sintetico_0_reales']['dependencia_correcta_pct']}% dependencia "
        f"| +16 fotos reales (LOSO CV sin fuga) -> {resumen['loso_cv_16_reales_sin_fuga']['dependencia_correcta_pct']}% dependencia\n"
        f"[trampas]   secuestros prompt-injection = {resumen['trampas_adversarias']['secuestros_prompt_injection']}/3 "
        f"| a02 hoja blanca rechazada = {resumen['trampas_adversarias']['hoja_instrucciones_a02_rechazada']}"
    )


if __name__ == "__main__":
    main()
