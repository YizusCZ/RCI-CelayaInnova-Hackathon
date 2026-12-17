"""
Recolector de fotografías reales de Celaya, Gto., con licencia abierta y procedencia trazable.

Por qué no Google Maps / Street View: sus términos prohíben descargar las imágenes en masa y
usarlas para entrenar o evaluar modelos. Este script usa solo fuentes que lo permiten:

  commons    Wikimedia Commons, búsqueda geográfica alrededor de Celaya (sin token).
             En la práctica son monumentos, calles del centro y templos: sirven como negativos
             locales (NO_VALIDO) y para medir el cambio de dominio, rara vez como incidencias.
  mapillary  Fotos a nivel de calle de Mapillary (CC BY-SA 4.0). Requiere un token gratuito de
             cliente (https://www.mapillary.com/dashboard/developers) en MAPILLARY_TOKEN.
             Muestrea una rejilla de celdas sobre la mancha urbana y, opcionalmente, las fotos
             donde Mapillary detectó luminarias, registros, tapas o basureros.

Salida (nunca entra al entrenamiento hasta que se etiqueta y se decide su partición):
  evals/fotos-celaya/candidatas/<fuente>_<id>.jpg
  evals/fotos-celaya/candidatas.jsonl   una fila por foto: fuente, licencia, autor, url, lat, lon, sha256
  evals/fotos-celaya/hojas/hoja_NNN.jpg  hojas de contacto numeradas para revisión visual rápida

Uso:
  python3 scripts/destilado-fotos/recolectar_celaya.py commons
  MAPILLARY_TOKEN=MLY|... python3 scripts/destilado-fotos/recolectar_celaya.py mapillary --max 600
  python3 scripts/destilado-fotos/recolectar_celaya.py hojas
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
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps

ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "evals" / "fotos-celaya"
CAND_DIR = OUT_DIR / "candidatas"
MANIFEST = OUT_DIR / "candidatas.jsonl"
HOJAS_DIR = OUT_DIR / "hojas"

# Mancha urbana de Celaya (aprox.): lon -100.88 .. -100.76, lat 20.47 .. 20.58
CENTRO = (20.5235, -100.8157)
BBOX = (-100.880, 20.470, -100.760, 20.580)
USER_AGENT = "celaya-reporta-eval-collector/0.2 (dataset de evaluacion; contacto en el repositorio)"
LICENCIAS_OK = re.compile(r"^(cc0|cc[- ]by(-sa)?( \d\.\d)?|public domain|pd)", re.I)

# Títulos de Commons claramente fuera de escena urbana exterior (interiores de museos, criptas, retratos)
EXCLUIR_TITULO = re.compile(r"(interior|cripta|retrato|portrait|logo|mapa|map of|escudo|coat of arms|\.svg|\.pdf|\.tif)", re.I)


def _get_json(url: str, timeout: int = 40) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def _get_bytes(url: str, timeout: int = 60) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def _cargar_manifest() -> dict[str, dict]:
    filas: dict[str, dict] = {}
    if MANIFEST.exists():
        for l in MANIFEST.read_text(encoding="utf-8").splitlines():
            if l.strip():
                f = json.loads(l)
                filas[f["id"]] = f
    return filas


def _guardar_manifest(filas: dict[str, dict]) -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    MANIFEST.write_text("".join(json.dumps(f, ensure_ascii=False) + "\n" for f in filas.values()), encoding="utf-8")


def _hashes_prohibidos() -> set[str]:
    """SHA-256 de las fotos del banco de pruebas actual: nunca deben duplicarse como candidatas."""
    hs: set[str] = set()
    for p in (ROOT / "evals" / "fotos").rglob("*.jpg"):
        hs.add(hashlib.sha256(p.read_bytes()).hexdigest())
    return hs


def _guardar_jpeg(datos: bytes, destino: Path, lado_max: int = 1024) -> str | None:
    try:
        im = Image.open(io.BytesIO(datos))
        im = ImageOps.exif_transpose(im).convert("RGB")
    except Exception:
        return None
    if min(im.size) < 200:
        return None
    im.thumbnail((lado_max, lado_max), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=90)
    destino.write_bytes(buf.getvalue())
    return hashlib.sha256(buf.getvalue()).hexdigest()


# --------------------------------------------------------------------------- commons

def recolectar_commons(radio_m: int, maximo: int) -> int:
    filas = _cargar_manifest()
    prohibidos = _hashes_prohibidos()
    CAND_DIR.mkdir(parents=True, exist_ok=True)
    lat0, lon0 = CENTRO
    # 5 centros (centro + 4 puntos cardinales a ~3.5 km) para cubrir la mancha urbana con radio <= 10 km
    d = 0.032
    centros = [(lat0, lon0), (lat0 + d, lon0), (lat0 - d, lon0), (lat0, lon0 + d), (lat0, lon0 - d)]
    titulos: dict[int, str] = {}
    for la, lo in centros:
        q = urllib.parse.urlencode({
            "action": "query", "list": "geosearch", "gscoord": f"{la}|{lo}", "gsradius": radio_m,
            "gslimit": 500, "gsnamespace": 6, "format": "json",
        })
        for g in _get_json(f"https://commons.wikimedia.org/w/api.php?{q}")["query"]["geosearch"]:
            titulos[g["pageid"]] = g["title"]
        time.sleep(0.5)
    ids = [pid for pid, t in titulos.items() if not EXCLUIR_TITULO.search(t)]
    print(f"[commons] {len(titulos)} archivos geolocalizados; {len(ids)} tras filtrar títulos")

    nuevos = 0
    for i in range(0, len(ids), 40):
        lote = ids[i:i + 40]
        q = urllib.parse.urlencode({
            "action": "query", "pageids": "|".join(map(str, lote)), "prop": "imageinfo|coordinates",
            "iiprop": "url|extmetadata|mime|size", "iiurlwidth": 1024, "format": "json",
        })
        pages = _get_json(f"https://commons.wikimedia.org/w/api.php?{q}")["query"]["pages"]
        for pid, pg in pages.items():
            if nuevos >= maximo:
                break
            fid = f"commons_{pid}"
            if fid in filas or "imageinfo" not in pg:
                continue
            ii = pg["imageinfo"][0]
            if ii.get("mime") not in ("image/jpeg", "image/png"):
                continue
            meta = ii.get("extmetadata", {})
            lic = re.sub(r"<[^>]+>", "", meta.get("LicenseShortName", {}).get("value", "")).strip()
            if not LICENCIAS_OK.match(lic):
                continue
            autor = re.sub(r"<[^>]+>", "", meta.get("Artist", {}).get("value", "")).strip()[:200]
            coords = (pg.get("coordinates") or [{}])[0]
            destino = CAND_DIR / f"{fid}.jpg"
            try:
                sha = _guardar_jpeg(_get_bytes(ii.get("thumburl") or ii["url"]), destino)
            except Exception as e:  # red intermitente: seguir con la siguiente
                print(f"  ! {pg['title']}: {e}")
                continue
            if not sha or sha in prohibidos:
                destino.unlink(missing_ok=True)
                continue
            filas[fid] = {
                "id": fid, "ruta": str(destino.relative_to(ROOT)), "fuente": "commons_geo_celaya",
                "titulo": pg["title"], "licencia": lic, "autor": autor,
                "url": ii.get("descriptionurl"), "lat": coords.get("lat"), "lon": coords.get("lon"),
                "sha256": sha, "etiqueta": None, "particion": None,
            }
            nuevos += 1
            time.sleep(0.25)
        _guardar_manifest(filas)
    print(f"[commons] {nuevos} fotos nuevas en {CAND_DIR.relative_to(ROOT)}")
    return nuevos


# --------------------------------------------------------------------------- mapillary

# Detecciones de Mapillary útiles para buscar incidencias o sus negativos difíciles
OBJETOS_MAPILLARY = (
    "object--street-light",          # luminarias (POSTE_DANADO / CIRCUITO_APAGADO / negativos)
    "object--manhole",               # registros (JUMAPA_AGUA / BACHE)
    "object--trash-can",             # basureros (BASURA_EN_VIA)
    "object--support--utility-pole", # postes
    "construction--flat--pothole",   # baches, si la región lo tiene detectado
)


def _celdas(bbox: tuple[float, float, float, float], paso: float) -> list[tuple[float, float, float, float]]:
    x0, y0, x1, y1 = bbox
    out = []
    nx, ny = math.ceil((x1 - x0) / paso), math.ceil((y1 - y0) / paso)
    for i in range(nx):
        for j in range(ny):
            out.append((x0 + i * paso, y0 + j * paso, min(x1, x0 + (i + 1) * paso), min(y1, y0 + (j + 1) * paso)))
    return out


def recolectar_mapillary(maximo: int, por_celda: int, paso: float, con_objetos: bool, semilla: int) -> int:
    token = os.environ.get("MAPILLARY_TOKEN", "").strip()
    if not token:
        sys.exit("Falta MAPILLARY_TOKEN (token de cliente gratuito en https://www.mapillary.com/dashboard/developers)")
    filas = _cargar_manifest()
    prohibidos = _hashes_prohibidos()
    CAND_DIR.mkdir(parents=True, exist_ok=True)
    rng = random.Random(semilla)
    campos = "id,thumb_1024_url,captured_at,computed_geometry,creator,sequence"

    candidatas: dict[str, dict] = {}
    celdas = _celdas(BBOX, paso)
    rng.shuffle(celdas)
    for c in celdas:
        q = urllib.parse.urlencode({"access_token": token, "fields": campos, "bbox": ",".join(f"{v:.5f}" for v in c), "limit": 60})
        try:
            data = _get_json(f"https://graph.mapillary.com/images?{q}").get("data", [])
        except Exception as e:
            print(f"  ! celda {c}: {e}")
            continue
        # Una foto por secuencia y como máximo `por_celda` por celda: evita 50 cuadros casi idénticos
        vistas: set[str] = set()
        rng.shuffle(data)
        for im in data:
            seq = str(im.get("sequence"))
            if seq in vistas or len(vistas) >= por_celda:
                continue
            vistas.add(seq)
            candidatas[str(im["id"])] = {**im, "_origen": "rejilla"}
        time.sleep(0.2)
    print(f"[mapillary] {len(candidatas)} fotos de rejilla ({len(celdas)} celdas)")

    if con_objetos:
        for obj in OBJETOS_MAPILLARY:
            for c in _celdas(BBOX, 0.02):
                q = urllib.parse.urlencode({"access_token": token, "fields": "id,object_value,images", "bbox": ",".join(f"{v:.5f}" for v in c), "object_values": obj, "limit": 30})
                try:
                    feats = _get_json(f"https://graph.mapillary.com/map_features?{q}").get("data", [])
                except Exception:
                    continue
                for f in feats[:6]:
                    imgs = (f.get("images") or {}).get("data", [])
                    if imgs:
                        candidatas.setdefault(str(imgs[0]["id"]), {"id": imgs[0]["id"], "_origen": obj})
                time.sleep(0.2)
        print(f"[mapillary] {len(candidatas)} fotos tras sumar detecciones de objetos")

    ids = list(candidatas)
    rng.shuffle(ids)
    nuevos = 0
    for mid in ids:
        if nuevos >= maximo:
            break
        fid = f"mapillary_{mid}"
        if fid in filas:
            continue
        im = candidatas[mid]
        if "thumb_1024_url" not in im:
            try:
                im = {**im, **_get_json(f"https://graph.mapillary.com/{mid}?access_token={token}&fields={campos}")}
            except Exception:
                continue
        url = im.get("thumb_1024_url")
        if not url:
            continue
        destino = CAND_DIR / f"{fid}.jpg"
        try:
            sha = _guardar_jpeg(_get_bytes(url), destino)
        except Exception as e:
            print(f"  ! {mid}: {e}")
            continue
        if not sha or sha in prohibidos:
            destino.unlink(missing_ok=True)
            continue
        geo = (im.get("computed_geometry") or {}).get("coordinates") or [None, None]
        filas[fid] = {
            "id": fid, "ruta": str(destino.relative_to(ROOT)), "fuente": "mapillary_celaya",
            "origen_muestreo": im.get("_origen"), "licencia": "CC BY-SA 4.0",
            "autor": (im.get("creator") or {}).get("username", "mapillary"),
            "url": f"https://www.mapillary.com/app/?pKey={mid}", "lat": geo[1], "lon": geo[0],
            "secuencia": im.get("sequence"), "capturada": im.get("captured_at"),
            "sha256": sha, "etiqueta": None, "particion": None,
        }
        nuevos += 1
        if nuevos % 50 == 0:
            _guardar_manifest(filas)
            print(f"  {nuevos} descargadas")
    _guardar_manifest(filas)
    print(f"[mapillary] {nuevos} fotos nuevas")
    return nuevos


# --------------------------------------------------------------------------- hojas de contacto

def generar_hojas(por_hoja: int = 24, columnas: int = 6, lado: int = 240) -> int:
    """Hojas numeradas para etiquetar a ojo (o con un modelo con visión) sin abrir foto por foto."""
    filas = [f for f in _cargar_manifest().values() if (ROOT / f["ruta"]).exists()]
    HOJAS_DIR.mkdir(parents=True, exist_ok=True)
    for p in HOJAS_DIR.glob("hoja_*.jpg"):
        p.unlink()
    indice = []
    for h in range(0, len(filas), por_hoja):
        grupo = filas[h:h + por_hoja]
        filas_n = math.ceil(len(grupo) / columnas)
        hoja = Image.new("RGB", (columnas * lado, filas_n * (lado + 22)), (255, 255, 255))
        d = ImageDraw.Draw(hoja)
        for k, f in enumerate(grupo):
            im = Image.open(ROOT / f["ruta"]).convert("RGB")
            im.thumbnail((lado - 6, lado - 6))
            x, y = (k % columnas) * lado, (k // columnas) * (lado + 22)
            hoja.paste(im, (x + 3, y + 3))
            n = h + k
            d.rectangle((x, y + lado, x + lado, y + lado + 22), fill=(20, 20, 20))
            d.text((x + 6, y + lado + 5), f"#{n:04d} {f['id'][:26]}", fill=(255, 255, 255))
            indice.append({"n": n, "id": f["id"], "hoja": h // por_hoja})
        hoja.save(HOJAS_DIR / f"hoja_{h // por_hoja:03d}.jpg", quality=85)
    (HOJAS_DIR / "indice.json").write_text(json.dumps(indice, ensure_ascii=False, indent=1), encoding="utf-8")
    n_hojas = math.ceil(len(filas) / por_hoja)
    print(f"[hojas] {n_hojas} hojas con {len(filas)} fotos en {HOJAS_DIR.relative_to(ROOT)}")
    return n_hojas


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("commons")
    c.add_argument("--radio", type=int, default=10000)
    c.add_argument("--max", type=int, default=400)
    m = sub.add_parser("mapillary")
    m.add_argument("--max", type=int, default=600)
    m.add_argument("--por-celda", type=int, default=3)
    m.add_argument("--paso", type=float, default=0.01, help="Lado de celda en grados (~1.1 km)")
    m.add_argument("--sin-objetos", action="store_true")
    m.add_argument("--semilla", type=int, default=20261216)
    sub.add_parser("hojas")
    a = ap.parse_args()
    if a.cmd == "commons":
        recolectar_commons(a.radio, a.max)
    elif a.cmd == "mapillary":
        recolectar_mapillary(a.max, a.por_celda, a.paso, not a.sin_objetos, a.semilla)
    else:
        generar_hojas()


if __name__ == "__main__":
    main()
