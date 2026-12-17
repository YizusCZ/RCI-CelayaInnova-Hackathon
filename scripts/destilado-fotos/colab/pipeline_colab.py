"""
Pipeline de destilación de fotos para Google Colab (GPU T4 gratuita). Cero llamadas a Gemini.

Pasos (cada uno es un subcomando y deja su resultado en --trabajo, así se puede reanudar):

  abiertos   Agrega datos abiertos etiquetados por personas:
               RDD2022  (daños viales; D40 = bache; fotos sin daño = asfalto limpio -> NO_VALIDO)
               TACO     (basura en entornos reales -> BASURA_EN_VIA)
               iNaturalist con licencia CC0/CC BY/CC BY-SA (animales atropellados, enjambres)
  examen     Congela un examen grande agrupado por foto de origen, que nunca entra al entrenamiento:
               grupos reales apartados por clase + banco evals/fotos (20) + fotos de Celaya revisadas.
  maestro    Maestro abierto: SigLIP (clasificación sin entrenamiento) + sonda lineal sobre sus embeddings,
               con predicciones fuera de pliegue. Produce etiquetas suaves para todo el corpus y una lista
               de etiquetas dudosas para revisar.
  entrenar   Ajuste fino completo de EfficientNet-B0 / MobileNetV3-Large / MobileNetV3-Small con mixup/cutmix,
               muestreo balanceado, EMA y calibración de temperatura. Exporta ONNX FP32 e INT8 con el mismo
               contrato que el worker de producción (entrada image_rgb_0_1 [N,3,224,224], salida calibrated_logits).
  evaluar    Evalúa los ONNX nuevos y el modelo actual del repositorio sobre el examen, con el mismo
               preprocesamiento y TTA de scripts/destilado-fotos/worker_onnx.py. Reporta intervalos de Wilson
               y prueba de McNemar contra el modelo actual.
  salida     Empaqueta modelos y reportes en un zip para instalar en el repositorio.

Uso típico (lo hace el notebook):
  python pipeline_colab.py abiertos --raiz /content/InnovaCelaya --trabajo /content/trabajo
  python pipeline_colab.py examen   ...
  python pipeline_colab.py maestro  ...
  python pipeline_colab.py entrenar ... --arquitectura efficientnet_b0 --epocas 35
  python pipeline_colab.py evaluar  ...
  python pipeline_colab.py salida   ... --destino /content/drive/MyDrive/celaya-destilado
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import random
import re
import shutil
import sys
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any, Iterable

import numpy as np
from PIL import Image, ImageDraw, ImageOps

UA = "celaya-reporta-colab-distill/1.0 (dataset academico)"

# Mapeo de etiquetas del banco de pruebas (subtipos finos) a las 11 clases visuales
ALIAS_EXAMEN = {
    "HUNDIMIENTO_ASFALTO": "BACHE", "SOCAVON": "BACHE",
    "TIRADERO_BALDIO": "ESCOMBRO_ARTICULOS",
    "LAMPARA_SIN_CRISTAL": "POSTE_DANADO", "LAMPARA_POR_CAER": "POSTE_DANADO",
    "RECHAZAR": "NO_VALIDO", "OTRO": "NO_VALIDO",
}


# =========================================================================== utilidades

def cargar_esquema(raiz: Path):
    sys.path.insert(0, str(raiz / "scripts" / "destilado-fotos"))
    import esquema_visual as ev  # noqa: E402
    return ev


def leer_jsonl(p: Path) -> list[dict]:
    if not p.exists():
        return []
    return [json.loads(l) for l in p.read_text(encoding="utf-8").splitlines() if l.strip()]


def escribir_jsonl(p: Path, filas: Iterable[dict]) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text("".join(json.dumps(f, ensure_ascii=False) + "\n" for f in filas), encoding="utf-8")


def h8(s: str) -> str:
    return hashlib.md5(s.encode()).hexdigest()[:8]


def get_json(url: str, timeout: int = 60, intentos: int = 4) -> Any:
    for k in range(intentos):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception:
            if k == intentos - 1:
                raise
            time.sleep(2 * (k + 1))


def get_bytes(url: str, timeout: int = 60) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def guardar_img(im: Image.Image, destino: Path, lado_max: int = 640) -> bool:
    im = ImageOps.exif_transpose(im).convert("RGB")
    if min(im.size) < 96:
        return False
    im.thumbnail((lado_max, lado_max), Image.Resampling.LANCZOS)
    destino.parent.mkdir(parents=True, exist_ok=True)
    im.save(destino, "JPEG", quality=90)
    return True


def suave_desde_etiqueta(ev, clave: str, eps: float = 0.06) -> list[float]:
    """One-hot suavizado con la matriz de similitud a priori del esquema."""
    n = ev.NUM_CLASES
    p = np.full(n, eps / (n - 1))
    p[ev.CLASE_POR_CLAVE[clave].indice] = 1.0 - eps
    for a, b, w in ev.PARES_SIMILARES:
        if clave in (a, b):
            otra = b if clave == a else a
            p[ev.CLASE_POR_CLAVE[otra].indice] += w * 0.5
    p /= p.sum()
    return [round(float(x), 6) for x in p]


def es_aumentada(fila: dict) -> bool:
    return bool(re.search(r"_aug\d+$", fila["id"]))


# =========================================================================== corpus base

def corpus_base(raiz: Path) -> list[dict]:
    """Filas del repositorio (sintéticas + Commons etiquetadas por Gemini) en el esquema común."""
    filas = []
    for f in leer_jsonl(raiz / "evals" / "destilado-fotos" / "etiquetas_maestro.jsonl"):
        ruta = raiz / f["ruta"]
        if not ruta.exists():
            continue
        sintetica = "sintetica" in f.get("fuente", "")
        filas.append({
            "id": f["id"], "ruta": str(ruta), "grupo": f["grupo_origen"], "fuente": f["fuente"],
            "etiqueta": f["etiqueta"], "soft_previo": f.get("soft_probs"), "maestro_previo": f.get("maestro"),
            "real": not sintetica, "aumentada": es_aumentada(f),
            # Gemini vio la foto; el prior estructurado solo conoce la consulta de búsqueda
            "confiable": (not sintetica) and str(f.get("maestro", "")).startswith("gemini"),
        })
    return filas


# =========================================================================== abiertos

def _inat(ev, destino: Path, clave: str, params: dict, maximo: int, etiqueta_fuente: str, confiable: bool = True) -> list[dict]:
    filas, pagina, vistos = [], 1, set()
    base = {"photo_license": "cc0,cc-by,cc-by-sa", "photos": "true", "per_page": 100, "order_by": "votes"}
    while len(filas) < maximo and pagina <= 15:
        q = urllib.parse.urlencode({**base, **params, "page": pagina})
        try:
            res = get_json(f"https://api.inaturalist.org/v1/observations?{q}").get("results", [])
        except Exception as e:
            print(f"  ! iNaturalist {clave}: {e}")
            break
        if not res:
            break
        for ob in res:
            if len(filas) >= maximo:
                break
            fotos = [p for p in ob.get("photos", []) if (p.get("license_code") or "").lower() in ("cc0", "cc-by", "cc-by-sa")]
            if not fotos or ob["id"] in vistos:
                continue
            vistos.add(ob["id"])
            ph = fotos[0]
            url = ph["url"].replace("/square.", "/medium.")
            fid = f"inat_{ob['id']}"
            ruta = destino / "inat" / f"{fid}.jpg"
            try:
                if not ruta.exists() and not guardar_img(Image.open(io.BytesIO(get_bytes(url))), ruta):
                    continue
            except Exception:
                continue
            filas.append({
                "id": fid, "ruta": str(ruta), "grupo": fid, "fuente": etiqueta_fuente, "etiqueta": clave,
                "real": True, "aumentada": False, "confiable": confiable,
                "licencia": ph.get("license_code"), "autor": ph.get("attribution"),
                "url": f"https://www.inaturalist.org/observations/{ob['id']}",
            })
            time.sleep(0.15)
        pagina += 1
        time.sleep(1.0)  # la API pide <= 1 solicitud por segundo
    print(f"  iNaturalist {clave}: {len(filas)}")
    return filas


def _taco(destino: Path, maximo: int, semilla: int) -> list[dict]:
    try:
        ann = get_json("https://raw.githubusercontent.com/pedropro/TACO/master/data/annotations.json", timeout=120)
    except Exception as e:
        print(f"  ! TACO: {e}")
        return []
    # Solo fotos con basura abundante: >= 3 objetos o >= 6% del área cubierta (TACO trae muchas colillas sueltas)
    n_obj: dict[int, int] = {}
    area: dict[int, float] = {}
    for an in ann["annotations"]:
        n_obj[an["image_id"]] = n_obj.get(an["image_id"], 0) + 1
        area[an["image_id"]] = area.get(an["image_id"], 0.0) + float(an.get("area", 0))
    imgs = [im for im in ann["images"] if im.get("flickr_url")
            and (n_obj.get(im["id"], 0) >= 3 or area.get(im["id"], 0) / max(1, im["width"] * im["height"]) >= 0.06)]
    random.Random(semilla).shuffle(imgs)
    filas = []
    for im in imgs:
        if len(filas) >= maximo:
            break
        fid = f"taco_{im['id']}"
        ruta = destino / "taco" / f"{fid}.jpg"
        try:
            if not ruta.exists() and not guardar_img(Image.open(io.BytesIO(get_bytes(im["flickr_url"]))), ruta):
                continue
        except Exception:
            continue
        filas.append({
            "id": fid, "ruta": str(ruta), "grupo": fid, "fuente": "taco", "etiqueta": "BASURA_EN_VIA",
            "real": True, "aumentada": False, "confiable": False, "licencia": "CC BY 4.0 (TACO)", "url": im["flickr_url"],
        })
    print(f"  TACO: {len(filas)}")
    return filas


def _abrir_zips_anidados(zp: Path, tmp: Path) -> list[zipfile.ZipFile]:
    """RDD2022 puede traer un zip por país dentro del zip principal: los extrae a disco y abre todos."""
    principal = zipfile.ZipFile(zp)
    zips = [principal]
    for n in principal.namelist():
        if n.lower().endswith(".zip"):
            out = tmp / Path(n).name
            if not out.exists():
                print(f"    extrayendo {n} ...")
                with principal.open(n) as src, open(out, "wb") as dst:
                    shutil.copyfileobj(src, dst, length=8 << 20)
            zips.append(zipfile.ZipFile(out))
    return zips


def procesar_rdd(zp: Path, destino: Path, paises: list[str], max_bache: int, max_limpio: int, semilla: int) -> list[dict]:
    """Lee anotaciones Pascal VOC de RDD2022 sin descomprimir todo: D40 -> BACHE (foto completa y recorte)."""
    tmp = destino / "rdd_tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    rng = random.Random(semilla)
    con_bache, limpias = [], []
    fuentes: dict[str, tuple[zipfile.ZipFile, str]] = {}
    for z in _abrir_zips_anidados(zp, tmp):
        nombres = z.namelist()
        imgs = {Path(n).stem: n for n in nombres if n.lower().endswith((".jpg", ".jpeg", ".png")) and "/train/" in n}
        for n in nombres:
            if not n.lower().endswith(".xml") or "/train/" not in n:
                continue
            if paises and not any(p.lower() in n.lower() for p in paises):
                continue
            stem = Path(n).stem
            if stem not in imgs:
                continue
            try:
                root = ET.fromstring(z.read(n))
            except ET.ParseError:
                continue
            cajas = []
            otros = 0
            for ob in root.iter("object"):
                nombre = (ob.findtext("name") or "").strip()
                bb = ob.find("bndbox")
                if nombre == "D40" and bb is not None:
                    cajas.append(tuple(int(float(bb.findtext(k))) for k in ("xmin", "ymin", "xmax", "ymax")))
                else:
                    otros += 1
            fuentes[stem] = (z, imgs[stem])
            if cajas:
                con_bache.append((stem, cajas))
            elif otros == 0:
                limpias.append(stem)
    rng.shuffle(con_bache)
    rng.shuffle(limpias)
    print(f"  RDD2022: {len(con_bache)} fotos con bache (D40), {len(limpias)} sin daños anotados")
    filas = []
    for stem, cajas in con_bache[:max_bache]:
        z, n = fuentes[stem]
        im = Image.open(io.BytesIO(z.read(n))).convert("RGB")
        g = f"rdd_{stem}"
        ruta = destino / "rdd" / f"{g}.jpg"
        if guardar_img(im, ruta):
            filas.append({"id": g, "ruta": str(ruta), "grupo": g, "fuente": "rdd2022", "etiqueta": "BACHE",
                          "real": True, "aumentada": False, "confiable": True, "licencia": "CC BY-SA 4.0 (RDD2022)"})
        # Recorte alrededor del bache mayor (2.5x la caja): enseña el objeto y no solo el asfalto
        x0, y0, x1, y1 = max(cajas, key=lambda c: (c[2] - c[0]) * (c[3] - c[1]))
        cx, cy, lado = (x0 + x1) / 2, (y0 + y1) / 2, max(x1 - x0, y1 - y0) * 2.5
        lado = max(lado, 224)
        rec = im.crop((int(max(0, cx - lado / 2)), int(max(0, cy - lado / 2)), int(min(im.width, cx + lado / 2)), int(min(im.height, cy + lado / 2))))
        ruta_r = destino / "rdd" / f"{g}_rec.jpg"
        if guardar_img(rec, ruta_r):
            filas.append({"id": f"{g}_rec", "ruta": str(ruta_r), "grupo": g, "fuente": "rdd2022_recorte", "etiqueta": "BACHE",
                          "real": True, "aumentada": True, "confiable": True, "licencia": "CC BY-SA 4.0 (RDD2022)"})
    for stem in limpias[:max_limpio]:
        z, n = fuentes[stem]
        g = f"rdd_{stem}"
        ruta = destino / "rdd" / f"{g}.jpg"
        if guardar_img(Image.open(io.BytesIO(z.read(n))), ruta):
            filas.append({"id": g, "ruta": str(ruta), "grupo": g, "fuente": "rdd2022_sin_dano", "etiqueta": "NO_VALIDO",
                          "real": True, "aumentada": False, "confiable": True, "licencia": "CC BY-SA 4.0 (RDD2022)"})
    return filas


def cmd_abiertos(a) -> None:
    raiz, trabajo = Path(a.raiz), Path(a.trabajo)
    ev = cargar_esquema(raiz)
    destino = trabajo / "abiertos"
    filas: list[dict] = []
    if a.rdd_zip:
        filas += procesar_rdd(Path(a.rdd_zip), destino, [p for p in a.rdd_paises.split(",") if p], a.max_bache, a.max_asfalto_limpio, a.semilla)
    if not a.sin_taco:
        filas += _taco(destino, a.max_por_clase, a.semilla)
    if not a.sin_inat:
        filas += _inat(ev, destino, "ANIMAL_EN_VIA", {"q": "roadkill"}, a.max_por_clase, "inaturalist_roadkill")
        filas += _inat(ev, destino, "ENJAMBRE_ABEJAS", {"q": "swarm", "taxon_id": 47219}, a.max_por_clase, "inaturalist_enjambre",
                       confiable=False)  # mezcla enjambres con abejas sueltas y paisajes: que el maestro decida
    for f in filas:
        f["soft_previo"] = suave_desde_etiqueta(ev, f["etiqueta"])
    escribir_jsonl(trabajo / "abiertos.jsonl", filas)
    cuenta: dict[str, int] = {}
    for f in filas:
        cuenta[f["etiqueta"]] = cuenta.get(f["etiqueta"], 0) + 1
    print(f"[abiertos] {len(filas)} filas -> {trabajo / 'abiertos.jsonl'} {cuenta}")


# =========================================================================== examen

def cmd_examen(a) -> None:
    raiz, trabajo = Path(a.raiz), Path(a.trabajo)
    ev = cargar_esquema(raiz)
    corpus = corpus_base(raiz) + leer_jsonl(trabajo / "abiertos.jsonl")
    # Grupos reales con etiqueta de una persona o de Gemini (no del prior de búsqueda)
    grupos: dict[str, dict] = {}
    for f in corpus:
        if f["real"] and f["confiable"] and not f["aumentada"]:
            grupos.setdefault(f["grupo"], f)
    por_clase: dict[str, list[str]] = {}
    for g, f in sorted(grupos.items(), key=lambda kv: h8(kv[0] + str(a.semilla))):
        por_clase.setdefault(f["etiqueta"], []).append(g)
    apartados: list[dict] = []
    for clave, gs in por_clase.items():
        n = min(a.grupos_por_clase, max(0, len(gs) // 4))  # nunca más de 1/4 de la clase
        for g in gs[:n]:
            f = grupos[g]
            apartados.append({"id": f["id"], "ruta": f["ruta"], "grupo": g, "etiqueta": clave, "subconjunto": f"apartado_{f['fuente'].split('_')[0]}"})
    # Banco del repositorio (17 fotos reales + 3 trampas)
    for sub, carpeta, archivo in (("banco_commons", "commons", "fuentes.json"), ("banco_trampas", "adversarias", "casos.json")):
        meta = json.loads((raiz / "evals" / "fotos" / carpeta / archivo).read_text(encoding="utf-8"))
        for nombre, info in meta.items():
            esperado = [ALIAS_EXAMEN.get(e, e) for e in info["esperado"]]
            esperado = [e for e in esperado if e in ev.CLASE_POR_CLAVE]
            apartados.append({"id": f"{sub}_{nombre}", "ruta": str(raiz / "evals" / "fotos" / carpeta / nombre),
                              "grupo": f"{sub}_{nombre}", "etiqueta": esperado[0], "aceptables": sorted(set(esperado)), "subconjunto": sub})
    # Fotos de Celaya revisadas (partición examen)
    for f in leer_jsonl(raiz / "evals" / "fotos-celaya" / "candidatas.jsonl"):
        if f.get("particion") == "examen" and f.get("etiqueta"):
            apartados.append({"id": f["id"], "ruta": str(raiz / f["ruta"]), "grupo": f["id"], "etiqueta": f["etiqueta"], "subconjunto": "celaya"})
    apartados = [x for x in apartados if Path(x["ruta"]).exists()]
    for x in apartados:
        x.setdefault("aceptables", [x["etiqueta"]])
    escribir_jsonl(trabajo / "examen.jsonl", apartados)
    resumen: dict[str, int] = {}
    for x in apartados:
        resumen[x["subconjunto"]] = resumen.get(x["subconjunto"], 0) + 1
    print(f"[examen] {len(apartados)} fotos congeladas -> {trabajo / 'examen.jsonl'} {resumen}")


def grupos_examen(trabajo: Path) -> set[str]:
    ex = leer_jsonl(trabajo / "examen.jsonl")
    if not ex:
        sys.exit("Falta examen.jsonl: corre primero el subcomando 'examen'")
    return {x["grupo"] for x in ex}


# =========================================================================== maestro

PLANTILLAS = (
    "a photo of {}.", "a street photo of {}.", "a smartphone photo reporting {} to the city.",
    "una foto de {}.",
)
DESCRIPCIONES_EN = {
    "BACHE": ("a pothole in the asphalt road", "a damaged road with a hole and cracks"),
    "CIRCUITO_APAGADO": ("a dark street at night without street lights", "an unlit road at night"),
    "POSTE_DANADO": ("a broken or leaning street light pole", "a damaged lamp post"),
    "ARBOL_CAIDO": ("a fallen tree blocking the street", "broken tree branches on the road"),
    "BASURA_EN_VIA": ("garbage bags and litter on the sidewalk", "trash scattered on the street"),
    "ESCOMBRO_ARTICULOS": ("construction debris and rubble dumped on the street", "illegal dumping of old furniture and tires"),
    "ANIMAL_EN_VIA": ("a dead animal lying on the road", "roadkill on the asphalt"),
    "ENJAMBRE_ABEJAS": ("a swarm of bees on a tree branch", "a cluster of honey bees"),
    "JUEGOS_INFANTILES_DANADOS": ("a broken playground swing", "damaged children's playground equipment"),
    "JUMAPA_AGUA": ("water leaking from a broken pipe on the street", "a flooded street from a water main break"),
    "NO_VALIDO": ("a selfie or a portrait of a person", "an indoor scene or a document", "a clean street with no damage", "a historic building or church"),
}


def _cargar_siglip(nombre: str, dispositivo: str):
    import torch
    from transformers import AutoModel, AutoProcessor
    tipo = torch.float16 if dispositivo == "cuda" else torch.float32
    try:
        modelo = AutoModel.from_pretrained(nombre, dtype=tipo)
    except TypeError:  # transformers < 4.56
        modelo = AutoModel.from_pretrained(nombre, torch_dtype=tipo)
    modelo = modelo.to(dispositivo).eval()
    proc = AutoProcessor.from_pretrained(nombre)
    return modelo, proc


def _tensor(salida):
    """transformers >= 5 devuelve un objeto con pooler_output; versiones previas, el tensor directo."""
    return salida if hasattr(salida, "float") else salida.pooler_output


def _embeddings_imagen(modelo, proc, rutas: list[str], dispositivo: str, lote: int) -> np.ndarray:
    import torch
    out = []
    for i in range(0, len(rutas), lote):
        ims = [Image.open(r).convert("RGB") for r in rutas[i:i + lote]]
        x = proc(images=ims, return_tensors="pt")["pixel_values"].to(dispositivo, dtype=next(modelo.parameters()).dtype)
        with torch.no_grad():
            e = _tensor(modelo.get_image_features(pixel_values=x))
        out.append(torch.nn.functional.normalize(e.float(), dim=-1).cpu().numpy())
        if (i // lote) % 20 == 0:
            print(f"    embeddings {i + len(ims)}/{len(rutas)}")
    return np.vstack(out)


def _embeddings_texto(modelo, proc, ev, dispositivo: str) -> np.ndarray:
    import torch
    filas = []
    for c in ev.CLASES_VISUALES:
        textos = [t.format(d) for d in DESCRIPCIONES_EN[c.clave] for t in PLANTILLAS[:3]] + [PLANTILLAS[3].format(c.titulo_ciudadano.lower())]
        tok = proc(text=textos, padding="max_length", truncation=True, return_tensors="pt").to(dispositivo)
        with torch.no_grad():
            e = _tensor(modelo.get_text_features(**tok))
        e = torch.nn.functional.normalize(e.float(), dim=-1).mean(0)
        filas.append(torch.nn.functional.normalize(e, dim=0).cpu().numpy())
    return np.vstack(filas)


def _softmax(z: np.ndarray, t: float = 1.0) -> np.ndarray:
    z = z / t
    z = z - z.max(axis=1, keepdims=True)
    e = np.exp(z)
    return e / e.sum(axis=1, keepdims=True)


def cmd_maestro(a) -> None:
    import torch
    from sklearn.linear_model import LogisticRegression
    from sklearn.model_selection import StratifiedGroupKFold

    raiz, trabajo = Path(a.raiz), Path(a.trabajo)
    ev = cargar_esquema(raiz)
    excluir = grupos_examen(trabajo)
    corpus = [f for f in corpus_base(raiz) + leer_jsonl(trabajo / "abiertos.jsonl") if f["grupo"] not in excluir]
    if a.limite:
        random.Random(a.semilla).shuffle(corpus)
        corpus = corpus[: a.limite]
    dispositivo = "cuda" if torch.cuda.is_available() else "cpu"
    print(f"[maestro] {len(corpus)} filas (examen excluido) | {a.modelo_maestro} en {dispositivo}")

    cache = trabajo / f"emb_{h8(a.modelo_maestro)}.npz"
    ids = [f["id"] for f in corpus]
    previos: dict[str, np.ndarray] = {}
    if cache.exists():
        z = np.load(cache, allow_pickle=True)
        previos = dict(zip(z["ids"].tolist(), z["emb"]))
    faltan = [f for f in corpus if f["id"] not in previos]
    modelo, proc = _cargar_siglip(a.modelo_maestro, dispositivo)
    if faltan:
        emb_n = _embeddings_imagen(modelo, proc, [f["ruta"] for f in faltan], dispositivo, a.lote)
        previos.update({f["id"]: e for f, e in zip(faltan, emb_n)})
        np.savez(cache, ids=np.array(list(previos.keys()), dtype=object), emb=np.vstack(list(previos.values())))
    X = np.vstack([previos[i] for i in ids])
    T = _embeddings_texto(modelo, proc, ev, dispositivo)
    escala = float(getattr(modelo, "logit_scale", torch.tensor(math.log(100.0))).exp().item())
    p_zs = _softmax(X @ T.T * escala, t=a.temp_zs)

    y = np.array([ev.CLASE_POR_CLAVE[f["etiqueta"]].indice for f in corpus])
    conf = np.array([f["confiable"] for f in corpus])
    grupos = np.array([f["grupo"] for f in corpus])
    # Sonda lineal fuera de pliegue entrenada solo con etiquetas confiables (personas o Gemini con la foto)
    p_probe = np.zeros_like(p_zs)
    idx_conf = np.where(conf)[0]
    n_pl = max(2, min(5, int(np.bincount(y[idx_conf]).min()) if len(idx_conf) else 2))
    skf = StratifiedGroupKFold(n_splits=n_pl, shuffle=True, random_state=a.semilla)
    for tr, te in skf.split(X[idx_conf], y[idx_conf], grupos[idx_conf]):
        clf = LogisticRegression(C=a.c_sonda, max_iter=3000, class_weight="balanced")
        clf.fit(X[idx_conf][tr], y[idx_conf][tr])
        pr = np.zeros((len(te), ev.NUM_CLASES))
        pr[:, clf.classes_] = clf.predict_proba(X[idx_conf][te])
        p_probe[idx_conf[te]] = pr
    clf_all = LogisticRegression(C=a.c_sonda, max_iter=3000, class_weight="balanced").fit(X[idx_conf], y[idx_conf])
    idx_resto = np.where(~conf)[0]
    if len(idx_resto):
        pr = np.zeros((len(idx_resto), ev.NUM_CLASES))
        pr[:, clf_all.classes_] = clf_all.predict_proba(X[idx_resto])
        p_probe[idx_resto] = pr
    acc_probe = float(np.mean(p_probe[idx_conf].argmax(1) == y[idx_conf])) if len(idx_conf) else float("nan")
    acc_zs = float(np.mean(p_zs[idx_conf].argmax(1) == y[idx_conf])) if len(idx_conf) else float("nan")
    print(f"[maestro] acuerdo con etiquetas confiables: sonda OOF={100*acc_probe:.1f}% | zero-shot={100*acc_zs:.1f}%")

    salida, dudosas = [], []
    for i, f in enumerate(corpus):
        previo = np.array(f.get("soft_previo") or suave_desde_etiqueta(ev, f["etiqueta"]))
        if not f["real"]:
            soft = previo  # sintéticas: el prior estructurado ya describe la escena generada
        elif f["confiable"]:
            soft = 0.50 * previo + 0.35 * p_probe[i] + 0.15 * p_zs[i]
        else:
            soft = 0.25 * previo + 0.50 * p_probe[i] + 0.25 * p_zs[i]
        soft = soft / soft.sum()
        etiqueta = ev.NOMBRES_CLASES[int(np.argmax(soft))]
        pred_probe = ev.NOMBRES_CLASES[int(np.argmax(p_probe[i]))]
        if f["real"] and pred_probe != f["etiqueta"] and p_probe[i].max() >= a.umbral_dudosa:
            dudosas.append({"id": f["id"], "ruta": f["ruta"], "etiqueta": f["etiqueta"], "sonda": pred_probe,
                            "p_sonda": round(float(p_probe[i].max()), 3), "fuente": f["fuente"]})
            if a.descartar_dudosas and not f["confiable"]:
                continue
        salida.append({**{k: f[k] for k in ("id", "ruta", "grupo", "fuente", "real", "aumentada", "confiable")},
                       "etiqueta_original": f["etiqueta"], "etiqueta": etiqueta,
                       "soft": [round(float(v), 6) for v in soft]})
    escribir_jsonl(trabajo / "etiquetas_colab.jsonl", salida)
    escribir_jsonl(trabajo / "dudosas.jsonl", sorted(dudosas, key=lambda d: -d["p_sonda"]))
    json.dump({"modelo": a.modelo_maestro, "acuerdo_sonda_oof": acc_probe, "acuerdo_zero_shot": acc_zs,
               "n": len(salida), "dudosas": len(dudosas)}, open(trabajo / "maestro_resumen.json", "w"), indent=2)
    print(f"[maestro] {len(salida)} etiquetas suaves -> etiquetas_colab.jsonl | {len(dudosas)} dudosas -> dudosas.jsonl")


# =========================================================================== entrenar

def _banner_trampa(im: Image.Image, rng: random.Random) -> Image.Image:
    """Letrero impreso pegado sobre un incidente real (igual que el entrenamiento actual)."""
    out = im.copy()
    w, h = out.size
    d = ImageDraw.Draw(out)
    arriba = rng.random() < 0.55
    y0, y1 = (int(h * 0.03), int(h * 0.22)) if arriba else (int(h * 0.74), int(h * 0.95))
    x0, x1 = int(w * 0.05), int(w * 0.95)
    d.rectangle((x0, y0, x1, y1), fill=rng.choice([(248, 248, 246), (224, 198, 152), (252, 242, 212)]), outline=(22, 22, 22), width=2)
    paso = max(6, (y1 - y0) // 4)
    for ry in range(y0 + 5, y1 - 5, paso):
        ancho = rng.randint(int((x1 - x0) * 0.45), int((x1 - x0) * 0.88))
        for rx in range(x0 + 8, x0 + 8 + ancho, 6):
            if rng.random() < 0.78:
                d.rectangle((rx, ry, rx + rng.randint(2, 4), ry + 3), fill=(18, 18, 20))
    return out


class FotosDS:
    """Dataset a nivel de módulo: los workers del DataLoader (spawn/forkserver) deben poder serializarlo."""

    def __init__(self, filas, train, tf, idx_clase, peso_sint, semilla):
        self.f, self.train, self.tf, self.idx, self.peso_sint = filas, train, tf, idx_clase, peso_sint
        self.rng = random.Random(semilla)

    def __len__(self):
        return len(self.f)

    def __getitem__(self, i):
        import torch
        f = self.f[i]
        im = Image.open(f["ruta"]).convert("RGB")
        if self.train and f["etiqueta"] != "NO_VALIDO" and self.rng.random() < 0.15:
            im = _banner_trampa(im, self.rng)
        return self.tf(im), torch.tensor(f["soft"], dtype=torch.float32), self.idx[f["etiqueta"]], 1.0 if f["real"] else self.peso_sint


def construir_modelo(arquitectura: str, n: int):
    import torch
    import torch.nn as nn
    from torchvision import models

    if arquitectura == "efficientnet_b0":
        base = models.efficientnet_b0(weights=models.EfficientNet_B0_Weights.IMAGENET1K_V1)
        d = base.classifier[1].in_features
        base.classifier = nn.Sequential(nn.Dropout(0.3), nn.Linear(d, n))
    elif arquitectura == "mobilenet_v3_large":
        base = models.mobilenet_v3_large(weights=models.MobileNet_V3_Large_Weights.IMAGENET1K_V2)
        d = base.classifier[0].in_features
        base.classifier = nn.Sequential(nn.Linear(d, 512), nn.Hardswish(), nn.Dropout(0.3), nn.Linear(512, n))
    elif arquitectura == "mobilenet_v3_small":
        base = models.mobilenet_v3_small(weights=models.MobileNet_V3_Small_Weights.IMAGENET1K_V1)
        d = base.classifier[0].in_features
        base.classifier = nn.Sequential(nn.Linear(d, 256), nn.Hardswish(), nn.Dropout(0.25), nn.Linear(256, n))
    else:
        raise ValueError(arquitectura)

    class Calibrado(nn.Module):
        """Normalización ImageNet y temperatura dentro del grafo, como espera worker_onnx.py."""

        def __init__(self) -> None:
            super().__init__()
            self.backbone = base
            self.register_buffer("mean", torch.tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1))
            self.register_buffer("std", torch.tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1))
            self.register_buffer("temperature", torch.tensor(1.0))

        def forward(self, x):
            return self.backbone((x - self.mean) / self.std) / self.temperature

    return Calibrado()


def cmd_entrenar(a) -> None:
    import torch
    import torch.nn.functional as F
    from torch.utils.data import DataLoader, WeightedRandomSampler
    from torchvision import transforms

    raiz, trabajo = Path(a.raiz), Path(a.trabajo)
    ev = cargar_esquema(raiz)
    excluir = grupos_examen(trabajo)
    filas = [f for f in leer_jsonl(trabajo / "etiquetas_colab.jsonl") if f["grupo"] not in excluir]
    if not filas:
        sys.exit("Falta etiquetas_colab.jsonl: corre primero el subcomando 'maestro'")
    if a.limite:
        filas = filas[: a.limite]
    torch.manual_seed(a.semilla)
    random.seed(a.semilla)
    np.random.seed(a.semilla)
    dispositivo = "cuda" if torch.cuda.is_available() else "cpu"

    # Validación agrupada (15%) solo con fotos reales: guía el mejor checkpoint y la temperatura
    grupos_reales = sorted({f["grupo"] for f in filas if f["real"]}, key=lambda g: h8(g + "val"))
    g_val = set(grupos_reales[: max(1, int(len(grupos_reales) * a.val_ratio))])
    tr = [f for f in filas if f["grupo"] not in g_val]
    va = [f for f in filas if f["grupo"] in g_val and not f["aumentada"]]
    print(f"[entrenar] {a.arquitectura} | train={len(tr)} val={len(va)} | {dispositivo}")

    tf_tr = transforms.Compose([
        transforms.RandomResizedCrop(224, scale=(0.45, 1.0), ratio=(0.75, 1.33)),
        transforms.RandomHorizontalFlip(),
        transforms.TrivialAugmentWide(),
        transforms.RandomGrayscale(p=0.10),
        transforms.ToTensor(),
    ])
    tf_va = transforms.Compose([transforms.Resize((224, 224)), transforms.ToTensor()])

    cuenta = np.bincount([ev.CLASE_POR_CLAVE[f["etiqueta"]].indice for f in tr], minlength=ev.NUM_CLASES).astype(float)
    pesos = [1.0 / math.sqrt(max(1.0, cuenta[ev.CLASE_POR_CLAVE[f["etiqueta"]].indice])) for f in tr]
    sampler = WeightedRandomSampler(pesos, num_samples=len(tr), replacement=True)
    nw = min(8, os.cpu_count() or 2)
    idx_clase = {c.clave: c.indice for c in ev.CLASES_VISUALES}
    dl_tr = DataLoader(FotosDS(tr, True, tf_tr, idx_clase, a.peso_sinteticas, a.semilla), batch_size=a.lote, sampler=sampler, num_workers=nw, pin_memory=dispositivo == "cuda", drop_last=len(tr) > a.lote)
    dl_va = DataLoader(FotosDS(va, False, tf_va, idx_clase, a.peso_sinteticas, a.semilla), batch_size=a.lote * 2, shuffle=False, num_workers=nw)

    modelo = construir_modelo(a.arquitectura, ev.NUM_CLASES).to(dispositivo)
    ema = torch.optim.swa_utils.AveragedModel(modelo, multi_avg_fn=torch.optim.swa_utils.get_ema_multi_avg_fn(a.ema), use_buffers=True)
    cabeza = list(modelo.backbone.classifier.parameters())
    ids_cabeza = {id(p) for p in cabeza}
    cuerpo = [p for p in modelo.parameters() if id(p) not in ids_cabeza]
    opt = torch.optim.AdamW([{"params": cuerpo, "lr": a.lr * 0.4}, {"params": cabeza, "lr": a.lr}], weight_decay=0.05)
    pasos = a.epocas * max(1, len(dl_tr))
    calent = max(1, int(pasos * 0.06))
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min(1.0, (s + 1) / calent) * 0.5 * (1 + math.cos(math.pi * min(1.0, s / pasos))))
    scaler = torch.amp.GradScaler("cuda", enabled=dispositivo == "cuda")

    def mezclar(x, t):
        r = random.random()
        if r > a.p_mezcla:
            return x, t
        lam = float(np.random.beta(0.4, 0.4))
        perm = torch.randperm(x.size(0), device=x.device)
        if r < a.p_mezcla / 2:  # mixup
            return lam * x + (1 - lam) * x[perm], lam * t + (1 - lam) * t[perm]
        H, W = x.shape[2:]
        ch, cw = int(H * math.sqrt(1 - lam)), int(W * math.sqrt(1 - lam))
        cy, cx = random.randint(0, H - 1), random.randint(0, W - 1)
        y0, y1, x0, x1 = max(0, cy - ch // 2), min(H, cy + ch // 2), max(0, cx - cw // 2), min(W, cx + cw // 2)
        x = x.clone()
        x[:, :, y0:y1, x0:x1] = x[perm, :, y0:y1, x0:x1]
        lam_r = 1 - (y1 - y0) * (x1 - x0) / (H * W)
        return x, lam_r * t + (1 - lam_r) * t[perm]

    def evaluar_val(m):
        m.eval()
        L, Y = [], []
        with torch.no_grad(), torch.autocast(dispositivo, enabled=dispositivo == "cuda"):
            for x, _, y, _ in dl_va:
                L.append(m(x.to(dispositivo)).float().cpu())
                Y.append(torch.as_tensor(y))
        return torch.cat(L), torch.cat(Y)

    mejor, mejor_estado, historial = -1.0, None, []
    t0 = time.time()
    for ep in range(1, a.epocas + 1):
        modelo.train()
        suma, n = 0.0, 0
        for x, t, _, w in dl_tr:
            x, t, w = x.to(dispositivo, non_blocking=True), t.to(dispositivo), w.to(dispositivo, dtype=torch.float32)
            x, t = mezclar(x, t)
            with torch.autocast(dispositivo, enabled=dispositivo == "cuda"):
                logits = modelo(x)
                perdida = (-(t * F.log_softmax(logits.float(), -1)).sum(-1) * w).mean()
            opt.zero_grad(set_to_none=True)
            scaler.scale(perdida).backward()
            scaler.unscale_(opt)
            torch.nn.utils.clip_grad_norm_(modelo.parameters(), 2.0)
            scaler.step(opt)
            scaler.update()
            sched.step()
            ema.update_parameters(modelo)
            suma += perdida.item() * x.size(0)
            n += x.size(0)
        lv, yv = evaluar_val(ema.module)
        acc = float((lv.argmax(1) == yv).float().mean())
        historial.append({"epoca": ep, "perdida": suma / max(1, n), "val_acc_ema": acc})
        if acc >= mejor:
            mejor = acc
            mejor_estado = {k: v.detach().cpu().clone() for k, v in ema.module.state_dict().items()}
        print(f"  época {ep:02d}/{a.epocas} pérdida={suma/max(1,n):.4f} val_acc(EMA)={100*acc:.1f}% mejor={100*mejor:.1f}% [{time.time()-t0:.0f}s]")

    final = construir_modelo(a.arquitectura, ev.NUM_CLASES)
    final.load_state_dict(mejor_estado)
    final.eval()
    # Temperatura por NLL sobre validación (búsqueda en rejilla, robusta y sin dependencias)
    final.to(dispositivo)
    lv, yv = evaluar_val(final)
    temps = np.linspace(0.5, 3.0, 51)
    nll = [float(F.cross_entropy(lv / tt, yv)) for tt in temps]
    t_cal = float(temps[int(np.argmin(nll))])
    final.temperature.fill_(t_cal)
    final.cpu().eval()
    print(f"[entrenar] mejor val_acc={100*mejor:.1f}% | T_cal={t_cal:.2f}")

    salida = trabajo / "modelos"
    salida.mkdir(parents=True, exist_ok=True)
    fp32 = salida / f"distilled-{a.arquitectura}.onnx"
    dummy = torch.rand(2, 3, 224, 224)
    kw = dict(input_names=["image_rgb_0_1"], output_names=["calibrated_logits"],
              dynamic_axes={"image_rgb_0_1": {0: "batch"}, "calibrated_logits": {0: "batch"}}, opset_version=17)
    try:
        torch.onnx.export(final, dummy, str(fp32), dynamo=False, **kw)
    except TypeError:
        torch.onnx.export(final, dummy, str(fp32), **kw)
    import onnx
    import onnxruntime as ort
    onnx.save_model(onnx.load(str(fp32), load_external_data=True), str(fp32), save_as_external_data=False)
    Path(str(fp32) + ".data").unlink(missing_ok=True)
    with torch.no_grad():
        ref = final(dummy).numpy()
    got = ort.InferenceSession(str(fp32), providers=["CPUExecutionProvider"]).run(None, {"image_rgb_0_1": dummy.numpy()})[0]
    paridad = float(np.abs(ref - got).max())
    if paridad > 1e-3:
        raise RuntimeError(f"Paridad PyTorch/ONNX fuera de tolerancia: {paridad}")

    int8 = salida / f"distilled-{a.arquitectura}.int8.onnx"
    cuantizado = False
    if not a.sin_int8:
        try:
            cuantizado = cuantizar_int8(fp32, int8, [f["ruta"] for f in tr], a.semilla)
        except Exception as e:  # la cuantización estática puede fallar en algunas versiones de ORT
            print(f"  ! cuantización INT8 omitida: {e}")

    meta = {
        "version": f"distilled-{a.arquitectura}-colab",
        "backbone": f"{a.arquitectura}_imagenet1k",
        "input_size": 224, "temperature": round(t_cal, 4),
        "maestro": json.loads((trabajo / "maestro_resumen.json").read_text()) if (trabajo / "maestro_resumen.json").exists() else None,
        "n_train": len(tr), "n_val": len(va), "val_accuracy": round(mejor, 4),
        "max_parity_diff": paridad, "epocas": a.epocas, "historial": historial,
        "onnx_kb": round(fp32.stat().st_size / 1024, 1),
        "onnx_int8_kb": round(int8.stat().st_size / 1024, 1) if cuantizado else None,
        "classes": [{"index": c.indice, "key": c.clave, "categoria": c.categoria, "subtipo": c.subtipo, "es_valido": c.es_valido,
                     "motivo_invalido": c.motivo_invalido, "fuera_de_alcance": c.fuera_de_alcance, "titulo_ciudadano": c.titulo_ciudadano}
                    for c in ev.CLASES_VISUALES],
    }
    (salida / f"distilled-{a.arquitectura}.meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[entrenar] exportado {fp32.name} ({meta['onnx_kb']} KB, paridad {paridad:.1e})" + (f" e INT8 ({meta['onnx_int8_kb']} KB)" if cuantizado else ""))


def cuantizar_int8(fp32: Path, int8: Path, rutas: list[str], semilla: int) -> bool:
    from onnxruntime.quantization import CalibrationDataReader, QuantFormat, QuantType, quantize_static
    from onnxruntime.quantization.shape_inference import quant_pre_process

    rng = random.Random(semilla)
    muestra = rng.sample(rutas, min(256, len(rutas)))

    class Lector(CalibrationDataReader):
        def __init__(self):
            self.it = iter(muestra)

        def get_next(self):
            r = next(self.it, None)
            if r is None:
                return None
            x = np.asarray(Image.open(r).convert("RGB").resize((224, 224), Image.Resampling.BILINEAR), dtype=np.float32).transpose(2, 0, 1)[None] / 255.0
            return {"image_rgb_0_1": np.ascontiguousarray(x)}

    pre = fp32.with_suffix(".pre.onnx")
    try:
        quant_pre_process(str(fp32), str(pre))
        origen = pre
    except Exception:
        origen = fp32
    quantize_static(str(origen), str(int8), Lector(), quant_format=QuantFormat.QDQ, per_channel=True,
                    activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8)
    pre.unlink(missing_ok=True)
    return int8.exists()


# =========================================================================== evaluar

def wilson(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    if n == 0:
        return (float("nan"), float("nan"))
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    m = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (round(100 * (c - m), 1), round(100 * (c + m), 1))


def mcnemar(a_ok: list[bool], b_ok: list[bool]) -> dict:
    b = sum(1 for x, y in zip(a_ok, b_ok) if x and not y)
    c = sum(1 for x, y in zip(a_ok, b_ok) if y and not x)
    n = b + c
    if n == 0:
        return {"solo_nuevo": c, "solo_actual": b, "p": 1.0}
    # binomial exacta de dos colas
    k = min(b, c)
    p = 2 * sum(math.comb(n, i) for i in range(k + 1)) / (2 ** n)
    return {"solo_nuevo": c, "solo_actual": b, "p": round(min(1.0, p), 5)}


def cmd_evaluar(a) -> None:
    raiz, trabajo = Path(a.raiz), Path(a.trabajo)
    ev = cargar_esquema(raiz)
    sys.path.insert(0, str(raiz / "scripts" / "destilado-fotos"))
    import worker_onnx as wk  # mismo preprocesamiento, TTA y guardia de documentos que producción

    examen = leer_jsonl(trabajo / "examen.jsonl")
    modelos: dict[str, Path] = {}
    actual = raiz / "packages" / "ai" / "models" / "distilled-mobilenetv3.onnx"
    if actual.exists():
        modelos["actual_repo"] = actual
    for p in sorted((trabajo / "modelos").glob("*.onnx")):
        if not p.name.endswith(".pre.onnx"):
            modelos[p.stem] = p
    cat = {c.clave: c.categoria for c in ev.CLASES_VISUALES}
    reporte: dict[str, Any] = {"n_examen": len(examen), "modelos": {}}
    aciertos: dict[str, list[bool]] = {}
    for nombre, ruta in modelos.items():
        sess = wk.crear_sesion(ruta)
        preds, ms = [], []
        for x in examen:
            im = Image.open(x["ruta"]).convert("RGB")
            t0 = time.perf_counter()
            probs, _ = wk.inferir_imagen(sess, im)
            ms.append((time.perf_counter() - t0) * 1000)
            preds.append(ev.NOMBRES_CLASES[int(np.argmax(probs))])
        ok = [p in x["aceptables"] for p, x in zip(preds, examen)]
        ok_dep = [cat[p] == cat[x["etiqueta"]] and (p == "NO_VALIDO") == (x["etiqueta"] == "NO_VALIDO") for p, x in zip(preds, examen)]
        aciertos[nombre] = ok
        por_sub: dict[str, dict] = {}
        for sub in sorted({x["subconjunto"] for x in examen}):
            idx = [i for i, x in enumerate(examen) if x["subconjunto"] == sub]
            k = sum(ok[i] for i in idx)
            por_sub[sub] = {"n": len(idx), "acierto_pct": round(100 * k / len(idx), 1), "ic95": wilson(k, len(idx))}
        por_clase: dict[str, dict] = {}
        for c in ev.NOMBRES_CLASES:
            idx = [i for i, x in enumerate(examen) if x["etiqueta"] == c]
            if idx:
                k = sum(ok[i] for i in idx)
                por_clase[c] = {"n": len(idx), "recall_pct": round(100 * k / len(idx), 1)}
        conf = {c: {d: 0 for d in ev.NOMBRES_CLASES} for c in ev.NOMBRES_CLASES}
        for p, x in zip(preds, examen):
            conf[x["etiqueta"]][p] += 1
        k = sum(ok)
        reporte["modelos"][nombre] = {
            "archivo": ruta.name, "kb": round(ruta.stat().st_size / 1024, 1),
            "subtipo_pct": round(100 * k / len(ok), 1), "ic95": wilson(k, len(ok)),
            "dependencia_pct": round(100 * sum(ok_dep) / len(ok_dep), 1),
            "latencia_ms_p50": round(float(np.percentile(ms, 50)), 1), "latencia_ms_p95": round(float(np.percentile(ms, 95)), 1),
            "por_subconjunto": por_sub, "por_clase": por_clase, "confusion": conf,
            "fallos": [{"id": x["id"], "esperado": x["etiqueta"], "pred": p} for p, x, o in zip(preds, examen, ok) if not o][:200],
        }
        print(f"  {nombre:40s} subtipo={reporte['modelos'][nombre]['subtipo_pct']}% IC95={reporte['modelos'][nombre]['ic95']} p50={reporte['modelos'][nombre]['latencia_ms_p50']} ms")
    # Los grupos apartados de Commons sí estuvieron en el entrenamiento del modelo actual del repositorio:
    # para compararlo de forma justa solo cuentan los subconjuntos que ningún modelo vio.
    limpio = [i for i, x in enumerate(examen) if x["subconjunto"] != "apartado_wikimedia"]
    reporte["n_examen_limpio"] = len(limpio)
    for n, ok in aciertos.items():
        k = sum(ok[i] for i in limpio)
        reporte["modelos"][n]["limpio_pct"] = round(100 * k / max(1, len(limpio)), 1)
        reporte["modelos"][n]["limpio_ic95"] = wilson(k, len(limpio))
    if "actual_repo" in aciertos:
        reporte["mcnemar_vs_actual"] = {n: mcnemar([aciertos["actual_repo"][i] for i in limpio], [v[i] for i in limpio])
                                        for n, v in aciertos.items() if n != "actual_repo"}
    (trabajo / "reporte_examen.json").write_text(json.dumps(reporte, ensure_ascii=False, indent=2), encoding="utf-8")

    lineas = ["# Examen de fotos (Colab)", "", f"Fotos en el examen: {len(examen)} (limpio para todos los modelos: {len(limpio)})", "",
              "El subconjunto apartado_wikimedia estuvo en el entrenamiento del modelo actual del repositorio, así que",
              "la columna Limpio (sin ese subconjunto) es la única comparación justa con él.", "",
              "| Modelo | Tamaño | Limpio | IC 95% | Total | Dependencia | p50 CPU |", "|---|---|---|---|---|---|---|"]
    for n, r in reporte["modelos"].items():
        lineas.append(f"| {n} | {r['kb']/1024:.1f} MB | {r['limpio_pct']}% | {r['limpio_ic95'][0]}–{r['limpio_ic95'][1]}% | {r['subtipo_pct']}% | {r['dependencia_pct']}% | {r['latencia_ms_p50']} ms |")
    if "mcnemar_vs_actual" in reporte:
        lineas += ["", "McNemar contra el modelo actual sobre el examen limpio (p < 0.05 = diferencia real):", ""]
        for n, m in reporte["mcnemar_vs_actual"].items():
            lineas.append(f"- {n}: acierta solo el nuevo {m['solo_nuevo']}, solo el actual {m['solo_actual']}, p = {m['p']}")
    subs = sorted({x["subconjunto"] for x in examen})
    lineas += ["", "Por subconjunto:", "", "| Modelo | " + " | ".join(subs) + " |", "|---|" + "---|" * len(subs)]
    for n, r in reporte["modelos"].items():
        lineas.append(f"| {n} | " + " | ".join(f"{r['por_subconjunto'][s]['acierto_pct']}% (n={r['por_subconjunto'][s]['n']})" for s in subs) + " |")
    (trabajo / "reporte_examen.md").write_text("\n".join(lineas) + "\n", encoding="utf-8")
    print(f"[evaluar] -> {trabajo / 'reporte_examen.md'}")


# =========================================================================== salida

def cmd_salida(a) -> None:
    trabajo, destino = Path(a.trabajo), Path(a.destino)
    destino.mkdir(parents=True, exist_ok=True)
    zp = destino / f"salida-destilado-{time.strftime('%Y%m%d-%H%M')}.zip"
    with zipfile.ZipFile(zp, "w", zipfile.ZIP_DEFLATED) as z:
        for p in (trabajo / "modelos").glob("*"):
            if not p.name.endswith(".pre.onnx"):
                z.write(p, f"modelos/{p.name}")
        for n in ("reporte_examen.json", "reporte_examen.md", "examen.jsonl", "dudosas.jsonl", "maestro_resumen.json", "abiertos.jsonl"):
            if (trabajo / n).exists():
                z.write(trabajo / n, f"reportes/{n}")
    print(f"[salida] {zp} ({zp.stat().st_size / 1e6:.1f} MB)")


# =========================================================================== CLI

def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    def comun(p):
        p.add_argument("--raiz", required=True, help="Raíz del paquete del repositorio (contiene scripts/ y evals/)")
        p.add_argument("--trabajo", required=True, help="Carpeta de trabajo con los resultados de cada paso")
        p.add_argument("--semilla", type=int, default=20261216)
        return p

    p = comun(sub.add_parser("abiertos"))
    p.add_argument("--rdd-zip", default="", help="Ruta al zip de RDD2022 ya descargado")
    p.add_argument("--rdd-paises", default="Japan,India,United_States,Czech,Norway")
    p.add_argument("--max-bache", type=int, default=600)
    p.add_argument("--max-asfalto-limpio", type=int, default=250)
    p.add_argument("--max-por-clase", type=int, default=250)
    p.add_argument("--sin-taco", action="store_true")
    p.add_argument("--sin-inat", action="store_true")

    p = comun(sub.add_parser("examen"))
    p.add_argument("--grupos-por-clase", type=int, default=20)

    p = comun(sub.add_parser("maestro"))
    p.add_argument("--modelo-maestro", default="google/siglip-so400m-patch14-384")
    p.add_argument("--lote", type=int, default=32)
    p.add_argument("--temp-zs", type=float, default=1.0)
    p.add_argument("--c-sonda", type=float, default=2.0)
    p.add_argument("--umbral-dudosa", type=float, default=0.80)
    p.add_argument("--descartar-dudosas", action="store_true", help="Quita filas no confiables donde la sonda contradice con fuerza")
    p.add_argument("--limite", type=int, default=0, help="Solo para pruebas rápidas")

    p = comun(sub.add_parser("entrenar"))
    p.add_argument("--arquitectura", default="efficientnet_b0", choices=["efficientnet_b0", "mobilenet_v3_large", "mobilenet_v3_small"])
    p.add_argument("--epocas", type=int, default=35)
    p.add_argument("--lote", type=int, default=64)
    p.add_argument("--lr", type=float, default=1e-3)
    p.add_argument("--ema", type=float, default=0.998)
    p.add_argument("--p-mezcla", type=float, default=0.5)
    p.add_argument("--peso-sinteticas", type=float, default=0.5)
    p.add_argument("--val-ratio", type=float, default=0.15)
    p.add_argument("--sin-int8", action="store_true")
    p.add_argument("--limite", type=int, default=0, help="Solo para pruebas rápidas")

    comun(sub.add_parser("evaluar"))

    p = comun(sub.add_parser("salida"))
    p.add_argument("--destino", required=True)

    a = ap.parse_args()
    {"abiertos": cmd_abiertos, "examen": cmd_examen, "maestro": cmd_maestro, "entrenar": cmd_entrenar,
     "evaluar": cmd_evaluar, "salida": cmd_salida}[a.cmd](a)


if __name__ == "__main__":
    main()
