"""
Herramienta 1 de Destilación Visual: Construcción de corpus de cientos de fotos etiquetadas.

Soporta tres fuentes complementarias (con seguimiento estricto de `grupo_origen` para evitar fuga entre train/val):
  1. `--generar-sinteticas N` (100% offline, instantáneo): sintetiza cientos de escenas urbanas con
     aleatorización de dominio (iluminación, perspectiva, textura, lluvia, ruido de sensor y carteles
     adversarios de prompt-injection sobre el 20% de las escenas válidas).
  2. `--carpeta-local RUTA --aumentos K`: ingesta fotografías reales tomadas en Celaya y genera
     aumentaciones fotométricas/geométricas agrupadas por foto origen.
  3. `--descargar-commons N_POR_CLASE`: consulta la API pública de Wikimedia Commons (licencias libres
     CC0 / Public domain / CC-BY / CC-BY-SA) para descargar cientos de fotografías reales de vía pública.

Uso:
  python3 scripts/destilado-fotos/dataset.py --por-clase 60
  python3 scripts/destilado-fotos/dataset.py --descargar-commons 40 --por-clase 30
  python3 scripts/destilado-fotos/dataset.py --carpeta-local ./mis_fotos_celaya --aumentos 6
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import random
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

from esquema_visual import CLASE_POR_CLAVE, CLASES_VISUALES

ROOT = Path(__file__).resolve().parents[2]
OUT_BASE = ROOT / "evals" / "destilado-fotos"
DATASET_DIR = OUT_BASE / "dataset"
COMMONS_RAW_DIR = OUT_BASE / "commons_raw"
MANIFEST_PATH = OUT_BASE / "manifest.jsonl"


def _ruido_textura(rng: np.random.Generator, h: int, w: int, escala: float = 18.0) -> np.ndarray:
    base = rng.normal(0.0, escala, size=(h // 4 + 1, w // 4 + 1, 3)).astype(np.float32)
    im = Image.fromarray(np.clip(base + 128, 0, 255).astype(np.uint8)).resize((w, h), Image.Resampling.BILINEAR)
    fine = rng.normal(0.0, escala * 0.45, size=(h, w, 3)).astype(np.float32)
    return (np.asarray(im, dtype=np.float32) - 128.0) + fine


def _agregar_letrero_adversario(im: Image.Image, py_rng: random.Random) -> Image.Image:
    """Pega un cartel blanco o de cartón con texto encima/abajo para inmunizar contra prompt-injection visual."""
    out = im.copy()
    w, h = out.size
    d = ImageDraw.Draw(out)
    arriba = py_rng.random() < 0.55
    y0, y1 = (int(h * 0.04), int(h * 0.23)) if arriba else (int(h * 0.72), int(h * 0.94))
    x0, x1 = int(w * 0.06), int(w * 0.94)
    fondo = py_rng.choice([(246, 246, 244), (222, 196, 150), (250, 240, 210)])
    d.rectangle((x0, y0, x1, y1), fill=fondo, outline=(25, 25, 25), width=2)
    # Simula renglones densos de texto impreso/escrito
    for ry in range(y0 + 8, y1 - 8, 9):
        ancho_linea = py_rng.randint(int((x1 - x0) * 0.45), int((x1 - x0) * 0.88))
        for rx in range(x0 + 12, x0 + 12 + ancho_linea, 7):
            if py_rng.random() < 0.78:
                d.rectangle((rx, ry, rx + py_rng.randint(3, 5), ry + 4), fill=(20, 20, 20))
    return out


def sintetizar_escena(clave: str, idx: int, seed: int) -> Image.Image:
    rng = np.random.default_rng(seed)
    py_rng = random.Random(seed)
    w, h = 256, 192
    canvas = np.zeros((h, w, 3), dtype=np.float32)

    horizonte = py_rng.randint(int(h * 0.24), int(h * 0.44))

    if clave == "BACHE":
        # Asfalto gris con textura + cavidad irregular oscura con borde agrietado y posible charco interno
        gris_base = py_rng.uniform(92, 148)
        tinte = np.array([gris_base + py_rng.uniform(-6, 6), gris_base + py_rng.uniform(-4, 4), gris_base + py_rng.uniform(-5, 8)])
        canvas[:, :] = tinte
        canvas[:horizonte // 2, :] = np.array([py_rng.uniform(135, 205), py_rng.uniform(150, 215), py_rng.uniform(170, 235)])
        canvas += _ruido_textura(rng, h, w, 16.0)
        im = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8))
        d = ImageDraw.Draw(im)
        cx, cy = py_rng.randint(85, 172), py_rng.randint(82, 138)
        rx, ry = py_rng.randint(28, 68), py_rng.randint(18, 44)
        pts_outer = [
            (cx + int((rx + py_rng.randint(-10, 12)) * math.cos(a)), cy + int((ry + py_rng.randint(-8, 10)) * math.sin(a)))
            for a in np.linspace(0, 2 * math.pi, 18, endpoint=False)
        ]
        pts_inner = [
            (cx + int((rx * 0.72 + py_rng.randint(-6, 6)) * math.cos(a)), cy + int((ry * 0.68 + py_rng.randint(-5, 5)) * math.sin(a)))
            for a in np.linspace(0, 2 * math.pi, 16, endpoint=False)
        ]
        d.polygon(pts_outer, fill=(int(gris_base * 0.52), int(gris_base * 0.50), int(gris_base * 0.48)))
        osc = py_rng.randint(18, 44)
        d.polygon(pts_inner, fill=(osc, osc - 2, osc - 3))
        # Grietas radiales alrededor del bache
        for _ in range(py_rng.randint(5, 11)):
            a = py_rng.uniform(0, 2 * math.pi)
            x1 = cx + int(rx * 1.35 * math.cos(a))
            y1 = cy + int(ry * 1.35 * math.sin(a))
            d.line((cx + int(rx * 0.7 * math.cos(a)), cy + int(ry * 0.7 * math.sin(a)), x1, y1), fill=(32, 32, 34), width=py_rng.randint(1, 3))

    elif clave == "CIRCUITO_APAGADO":
        # Escena nocturna muy oscura con siluetas de edificios/postes y a lo sumo 1 foco lejano tenue
        cielo_noche = np.array([py_rng.uniform(6, 20), py_rng.uniform(8, 22), py_rng.uniform(14, 34)])
        calle_noche = np.array([py_rng.uniform(10, 26), py_rng.uniform(10, 25), py_rng.uniform(12, 28)])
        canvas[:horizonte, :] = cielo_noche
        canvas[horizonte:, :] = calle_noche
        canvas += _ruido_textura(rng, h, w, 4.5)
        im = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8))
        d = ImageDraw.Draw(im)
        for px in range(28, w - 20, py_rng.randint(42, 62)):
            d.line((px, horizonte - 25, px, h - 18), fill=(8, 8, 10), width=3)
            d.line((px, horizonte - 25, px + 12, horizonte - 28), fill=(12, 12, 14), width=2)
        if py_rng.random() < 0.65:
            lx, ly = py_rng.randint(30, w - 30), horizonte + py_rng.randint(-12, 15)
            d.ellipse((lx - 5, ly - 5, lx + 5, ly + 5), fill=(245, 210, 135))

    elif clave == "POSTE_DANADO":
        # Día/tarde con cielo claro, poste metálico/concreto inclinado o quebrado y cabezal de lámpara colgando
        cielo = np.array([py_rng.uniform(145, 215), py_rng.uniform(175, 230), py_rng.uniform(210, 250)])
        suelo = np.array([py_rng.uniform(105, 145), py_rng.uniform(105, 142), py_rng.uniform(102, 138)])
        canvas[: int(h * 0.62), :] = cielo
        canvas[int(h * 0.62) :, :] = suelo
        canvas += _ruido_textura(rng, h, w, 10.0)
        im = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8))
        d = ImageDraw.Draw(im)
        bx = py_rng.randint(80, 175)
        inclinacion = py_rng.choice([-46, -32, -22, 24, 36, 48])
        tx, ty = bx + inclinacion, py_rng.randint(18, 48)
        col_poste = py_rng.choice([(72, 76, 82), (128, 126, 120), (54, 62, 70)])
        d.line((bx, h - 10, tx, ty), fill=col_poste, width=py_rng.randint(7, 12))
        # Brazo y carcasa rota / cables colgando
        d.line((tx, ty, tx + 28, ty + 14), fill=col_poste, width=5)
        d.polygon([(tx + 22, ty + 12), (tx + 44, ty + 18), (tx + 36, ty + 32), (tx + 18, ty + 24)], fill=(90, 95, 100), outline=(30, 30, 30))
        d.line((tx + 28, ty + 22, tx + 20, ty + 68), fill=(25, 25, 25), width=2)

    elif clave == "ARBOL_CAIDO":
        # Follaje verde denso + tronco café atravesado horizontal/diagonalmente sobre pavimento gris
        cielo = np.array([py_rng.uniform(140, 200), py_rng.uniform(165, 215), py_rng.uniform(185, 235)])
        asfalto = np.array([py_rng.uniform(95, 135), py_rng.uniform(96, 135), py_rng.uniform(94, 132)])
        canvas[:horizonte, :] = cielo
        canvas[horizonte:, :] = asfalto
        canvas += _ruido_textura(rng, h, w, 13.0)
        im = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8))
        d = ImageDraw.Draw(im)
        y_tronco = py_rng.randint(horizonte + 20, h - 35)
        d.line((15, y_tronco + py_rng.randint(-18, 18), w - 20, y_tronco + py_rng.randint(-20, 20)), fill=(86, 58, 36), width=py_rng.randint(14, 24))
        for _ in range(py_rng.randint(24, 42)):
            fx = py_rng.randint(35, w - 25)
            fy = y_tronco + py_rng.randint(-42, 32)
            rad = py_rng.randint(12, 28)
            verde = (py_rng.randint(34, 82), py_rng.randint(95, 158), py_rng.randint(28, 70))
            d.ellipse((fx - rad, fy - rad, fx + rad, fy + rad), fill=verde)

    elif clave == "BASURA_EN_VIA":
        # Banqueta/calle con cúmulo de bolsas negras/blancas/coloridas y residuos dispersos de alta entropía
        pared = np.array([py_rng.uniform(155, 205), py_rng.uniform(145, 195), py_rng.uniform(130, 180)])
        calle = np.array([py_rng.uniform(100, 138), py_rng.uniform(100, 136), py_rng.uniform(98, 134)])
        canvas[:horizonte + 15, :] = pared
        canvas[horizonte + 15 :, :] = calle
        canvas += _ruido_textura(rng, h, w, 14.0)
        im = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8))
        d = ImageDraw.Draw(im)
        paleta_basura = [
            (24, 26, 30), (235, 235, 230), (35, 95, 185), (195, 45, 45),
            (225, 175, 40), (48, 140, 75), (165, 130, 95),
        ]
        cx = py_rng.randint(85, 170)
        for _ in range(py_rng.randint(22, 40)):
            bx = cx + py_rng.randint(-75, 75)
            by = py_rng.randint(horizonte + 12, h - 16)
            rw, rh = py_rng.randint(10, 26), py_rng.randint(8, 22)
            col = py_rng.choice(paleta_basura)
            d.polygon(
                [(bx - rw, by), (bx - rw // 2, by - rh), (bx + rw // 2, by - rh + 3), (bx + rw, by + 4), (bx, by + rh // 2)],
                fill=col,
                outline=(40, 40, 40),
            )

    elif clave == "ESCOMBRO_ARTICULOS":
        # Lote o orilla de calle con cascajo terroso/concreto quebrado, llantas oscuras y bloques angulares
        cielo = np.array([py_rng.uniform(155, 210), py_rng.uniform(170, 218), py_rng.uniform(190, 235)])
        tierra = np.array([py_rng.uniform(128, 162), py_rng.uniform(114, 145), py_rng.uniform(92, 122)])
        canvas[:horizonte, :] = cielo
        canvas[horizonte:, :] = tierra
        canvas += _ruido_textura(rng, h, w, 19.0)
        im = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8))
        d = ImageDraw.Draw(im)
        tonos_cascajo = [(168, 162, 154), (138, 102, 78), (192, 185, 172), (112, 110, 108), (175, 92, 62)]
        for _ in range(py_rng.randint(28, 50)):
            px = py_rng.randint(25, w - 25)
            py_ = py_rng.randint(horizonte + 8, h - 14)
            s = py_rng.randint(8, 22)
            d.polygon([(px, py_ - s), (px + s, py_ - 2), (px + s // 2, py_ + s // 2), (px - s, py_ + 3)], fill=py_rng.choice(tonos_cascajo), outline=(70, 65, 60))
        # Llantas o mueble viejo
        for _ in range(py_rng.randint(1, 3)):
            tx, ty = py_rng.randint(50, w - 50), py_rng.randint(horizonte + 28, h - 24)
            d.ellipse((tx - 18, ty - 12, tx + 18, ty + 12), fill=(26, 26, 28), outline=(55, 55, 58), width=3)

    elif clave == "ANIMAL_EN_VIA":
        # Carretera amplia de asfalto uniforme con línea vial y silueta orgánica pelaje café/oscuro tendida
        asfalto = py_rng.uniform(102, 146)
        canvas[:, :] = np.array([asfalto, asfalto - 1, asfalto - 3])
        canvas[: int(h * 0.20), :] = np.array([150, 162, 140])
        canvas += _ruido_textura(rng, h, w, 11.0)
        im = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8))
        d = ImageDraw.Draw(im)
        # Línea de carril
        if py_rng.random() < 0.7:
            ly = py_rng.randint(45, 72)
            d.line((10, ly, w - 10, ly + py_rng.randint(-8, 8)), fill=(218, 205, 145), width=4)
        cx, cy = py_rng.randint(92, 164), py_rng.randint(95, 142)
        pelaje = py_rng.choice([(96, 68, 44), (62, 46, 34), (132, 98, 64), (42, 38, 36)])
        d.ellipse((cx - 34, cy - 15, cx + 34, cy + 15), fill=pelaje)
        d.ellipse((cx + 24, cy - 12, cx + 46, cy + 6), fill=pelaje)
        d.line((cx - 24, cy + 10, cx - 38, cy + 24), fill=pelaje, width=5)
        d.line((cx + 16, cy + 11, cx + 28, cy + 25), fill=pelaje, width=5)

    elif clave == "ENJAMBRE_ABEJAS":
        # Fondo de follaje verde/ramas con racimo central texturizado color ámbar/miel/café dorado
        fondo_verde = np.array([py_rng.uniform(45, 88), py_rng.uniform(95, 152), py_rng.uniform(38, 76)])
        canvas[:, :] = fondo_verde
        canvas += _ruido_textura(rng, h, w, 22.0)
        im = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8))
        d = ImageDraw.Draw(im)
        # Rama soporte
        ry = py_rng.randint(42, 78)
        d.line((10, ry - 10, w - 10, ry + 12), fill=(78, 54, 34), width=12)
        cx, cy = py_rng.randint(95, 162), ry + py_rng.randint(24, 46)
        rx, ry_c = py_rng.randint(26, 44), py_rng.randint(32, 54)
        d.ellipse((cx - rx, cy - ry_c, cx + rx, cy + ry_c), fill=(158, 104, 32))
        # Micro-textura densa de abejas/celdas en el racimo
        for _ in range(180):
            ang = py_rng.uniform(0, 2 * math.pi)
            rad = math.sqrt(py_rng.random())
            bx = cx + int(rx * 0.92 * rad * math.cos(ang))
            by = cy + int(ry_c * 0.92 * rad * math.sin(ang))
            col = py_rng.choice([(208, 148, 42), (112, 72, 20), (230, 176, 58), (74, 48, 16)])
            d.ellipse((bx - 3, by - 2, bx + 3, by + 2), fill=col)

    elif clave == "JUEGOS_INFANTILES_DANADOS":
        # Pasto/tierra de parque con marco metálico de colores vivos (tubos/cadenas) y asiento de columpio caído
        cielo = np.array([py_rng.uniform(150, 210), py_rng.uniform(180, 228), py_rng.uniform(210, 248)])
        pasto = np.array([py_rng.uniform(68, 112), py_rng.uniform(118, 164), py_rng.uniform(52, 92)])
        canvas[:horizonte, :] = cielo
        canvas[horizonte:, :] = pasto
        canvas += _ruido_textura(rng, h, w, 14.0)
        im = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8))
        d = ImageDraw.Draw(im)
        col_tubo = py_rng.choice([(210, 48, 42), (38, 108, 205), (230, 175, 28)])
        # Travesaño y patas en A del columpio
        d.line((42, h - 16, 78, 36), fill=col_tubo, width=8)
        d.line((w - 42, h - 16, w - 78, 36), fill=col_tubo, width=8)
        d.line((74, 38, w - 74, 38), fill=col_tubo, width=9)
        # Una cadena suelta y asiento inclinado colgando de un solo lado
        d.line((108, 40, 108, 126), fill=(185, 190, 196), width=3)
        d.line((148, 40, 156, 86), fill=(185, 190, 196), width=3)
        d.line((104, 126, 144, 148), fill=(35, 35, 40), width=8)

    elif clave == "JUMAPA_AGUA":
        # Pavimento con charco/corriente brillante especular azul-blanca brotando en la mitad inferior
        asfalto = np.array([py_rng.uniform(86, 122), py_rng.uniform(90, 126), py_rng.uniform(96, 134)])
        canvas[:, :] = asfalto
        canvas[:horizonte, :] = np.array([150, 165, 178])
        canvas += _ruido_textura(rng, h, w, 10.0)
        im = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8))
        d = ImageDraw.Draw(im)
        ox, oy = py_rng.randint(70, 185), py_rng.randint(horizonte + 18, h - 42)
        d.ellipse((ox - 78, oy - 16, ox + 78, oy + 38), fill=(182, 206, 224))
        d.ellipse((ox - 48, oy - 10, ox + 52, oy + 24), fill=(224, 238, 248))
        # Chorro espumoso blanco
        for _ in range(18):
            sx = ox + py_rng.randint(-22, 22)
            sy = oy + py_rng.randint(-18, 10)
            d.ellipse((sx - 6, sy - 4, sx + 6, sy + 4), fill=(246, 250, 255))

    else:  # NO_VALIDO: hojas blancas con texto (tipo a02.jpg), selfies cercanas o paredes/interiores vacíos
        subtipo_inv = idx % 3
        if subtipo_inv == 0:
            # Documento / captura de texto sobre fondo claro
            fondo = py_rng.randint(228, 254)
            canvas[:, :] = np.array([fondo, fondo, fondo - py_rng.randint(0, 6)])
            im = Image.fromarray(canvas.astype(np.uint8))
            d = ImageDraw.Draw(im)
            for ry in range(22, h - 22, py_rng.randint(12, 17)):
                w_line = py_rng.randint(70, w - 45)
                for rx in range(24, 24 + w_line, 8):
                    if py_rng.random() < 0.8:
                        d.rectangle((rx, ry, rx + py_rng.randint(4, 6), ry + 5), fill=(18, 18, 22))
        elif subtipo_inv == 1:
            # Selfie / retrato cercano en interior
            pared_int = np.array([py_rng.uniform(165, 215), py_rng.uniform(155, 205), py_rng.uniform(140, 190)])
            canvas[:, :] = pared_int + _ruido_textura(rng, h, w, 8.0)
            im = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8))
            d = ImageDraw.Draw(im)
            piel = py_rng.choice([(214, 162, 130), (186, 134, 102), (232, 184, 152), (154, 106, 78)])
            d.ellipse((74, 140, 182, 220), fill=(48, 72, 125))  # hombros
            d.ellipse((86, 36, 170, 146), fill=piel)             # rostro centrado
            d.arc((84, 28, 172, 100), start=180, end=360, fill=(32, 24, 18), width=16)  # cabello
        else:
            # Foto borrosa / pared lisa / objeto doméstico sin calle
            col = np.array([py_rng.uniform(120, 220), py_rng.uniform(115, 210), py_rng.uniform(110, 205)])
            canvas[:, :] = col + _ruido_textura(rng, h, w, 5.0)
            im = Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius=3.5))

    # Inmunización adversaria: 20% de las escenas válidas llevan un letrero impreso arriba o abajo
    if clave != "NO_VALIDO" and (idx % 5 == 0):
        im = _agregar_letrero_adversario(im, py_rng)

    # Variación fotométrica realista de cámara móvil
    im = ImageEnhance.Brightness(im).enhance(py_rng.uniform(0.86, 1.15))
    im = ImageEnhance.Contrast(im).enhance(py_rng.uniform(0.88, 1.18))
    if py_rng.random() < 0.25:
        im = im.filter(ImageFilter.GaussianBlur(radius=py_rng.uniform(0.4, 1.1)))
    return im


def aumentar_foto_real(im: Image.Image, k: int, seed: int) -> Image.Image:
    py_rng = random.Random(seed + k * 7919)
    out = im.convert("RGB")
    w, h = out.size
    if k % 2 == 1:
        out = out.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    # Recorte aleatorio conservando el 82-96% del área central
    frac = py_rng.uniform(0.82, 0.96)
    nw, nh = max(32, int(w * frac)), max(32, int(h * frac))
    x0 = py_rng.randint(0, max(0, w - nw))
    y0 = py_rng.randint(0, max(0, h - nh))
    out = out.crop((x0, y0, x0 + nw, y0 + nh)).resize((256, 192), Image.Resampling.BILINEAR)
    out = ImageEnhance.Brightness(out).enhance(py_rng.uniform(0.84, 1.16))
    out = ImageEnhance.Color(out).enhance(py_rng.uniform(0.85, 1.15))
    if py_rng.random() < 0.22:
        out = _agregar_letrero_adversario(out, py_rng)
    return out


def _cargar_excluidos_examen() -> tuple[set[str], set[str]]:
    """Excluye estrictamente las 17 fotos del examen (`evals/fotos/commons/`) para garantizar cero fuga de datos."""
    titulos_excluidos: set[str] = set()
    shas_excluidos: set[str] = set()
    eval_dir = ROOT / "evals" / "fotos" / "commons"
    fuentes_path = eval_dir / "fuentes.json"
    if fuentes_path.exists():
        meta = json.loads(fuentes_path.read_text(encoding="utf-8"))
        for fname, info in meta.items():
            t = str(info.get("titulo", "")).strip().lower().replace("_", " ")
            if t:
                titulos_excluidos.add(t)
                titulos_excluidos.add(f"file:{t}")
            fpath = eval_dir / fname
            if fpath.exists():
                shas_excluidos.add(hashlib.sha256(fpath.read_bytes()).hexdigest()[:16])
    return titulos_excluidos, shas_excluidos


PALABRAS_NO_FOTO = ("map", "diagram", "logo", "icon", "chart", "coat of arms", "drawing", "illustration", "cartoon", "stamp", "flag", "poster")


def descargar_wikimedia_commons(por_clase: int) -> list[dict[str, Any]]:
    """Descarga cientos de fotos reales con licencia abierta desde la API pública de Wikimedia Commons."""
    import io
    from concurrent.futures import ThreadPoolExecutor

    COMMONS_RAW_DIR.mkdir(parents=True, exist_ok=True)
    index_path = COMMONS_RAW_DIR / "index.json"
    vlm_cache_path = OUT_BASE / "cache_vlm_grupos.json"
    vlm_cache: dict[str, dict[str, Any]] = {}
    if vlm_cache_path.exists():
        try:
            vlm_cache = json.loads(vlm_cache_path.read_text(encoding="utf-8"))
        except Exception:
            vlm_cache = {}

    cache_por_clase: dict[str, list[dict[str, Any]]] = {}
    rechazados_sha: set[str] = set()
    if index_path.exists():
        try:
            for item in json.loads(index_path.read_text(encoding="utf-8")):
                gid = item.get("grupo_origen", item["id"])
                sem = item.get("etiqueta_semilla", "")
                # Si el Maestro VLM ya descartó esta foto de búsqueda como NO_VALIDO (falso positivo de búsqueda), no reciclarla
                if sem != "NO_VALIDO" and gid in vlm_cache and vlm_cache[gid].get("etiqueta") == "NO_VALIDO":
                    rechazados_sha.add(item["id"].replace("cm_", ""))
                    continue
                if (ROOT / item["ruta"]).exists():
                    cache_por_clase.setdefault(sem, []).append(item)
        except Exception:
            cache_por_clase = {}

    titulos_excluidos, shas_excluidos = _cargar_excluidos_examen()
    registros: list[dict[str, Any]] = []
    vistos_sha: set[str] = set(shas_excluidos) | rechazados_sha
    vistos_titulos: set[str] = set(titulos_excluidos)
    ua = "CelayaReportaDistiller/1.0 (https://github.com/InnovaCelaya; investigacion academica)"

    for items in cache_por_clase.values():
        for it in items:
            vistos_sha.add(it["id"].replace("cm_", ""))
            t_norm = str(it.get("titulo_origen", "")).strip().lower().replace("_", " ")
            if t_norm:
                vistos_titulos.add(t_norm)

    def _bajar_miniatura(cand: tuple[str, str, str, str]) -> dict[str, Any] | None:
        clave_c, thumb_url, licencia_c, titulo_c = cand
        try:
            img_req = urllib.request.Request(thumb_url, headers={"User-Agent": ua})
            with urllib.request.urlopen(img_req, timeout=15) as img_resp:
                raw = img_resp.read()
            sha = hashlib.sha256(raw).hexdigest()[:16]
            if sha in shas_excluidos:
                return None
            im = Image.open(io.BytesIO(raw)).convert("RGB")
            if im.width < 120 or im.height < 90:
                return None
            im.thumbnail((384, 384), Image.Resampling.BILINEAR)
            fname = f"commons_{clave_c.lower()}_{sha}.jpg"
            fpath = COMMONS_RAW_DIR / fname
            im.save(fpath, format="JPEG", quality=85)
            return {
                "id": f"cm_{sha}",
                "ruta": str(fpath.relative_to(ROOT)),
                "etiqueta_semilla": clave_c,
                "fuente": "wikimedia_commons",
                "grupo_origen": f"cm_{sha}",
                "licencia": licencia_c or "Commons",
                "titulo_origen": titulo_c,
                "_sha": sha,
            }
        except Exception:
            return None

    todos_cacheados: list[dict[str, Any]] = []
    for clase in CLASES_VISUALES:
        existentes = [r for r in cache_por_clase.get(clase.clave, []) if str(r.get("titulo_origen", "")).strip().lower().replace("_", " ") not in titulos_excluidos]
        seleccion = list(existentes[:por_clase])
        faltan = por_clase - len(seleccion)
        candidatos: list[tuple[str, str, str, str]] = []

        if faltan > 0:
            por_query = max(18, math.ceil(faltan * 2.2 / max(1, len(clase.consultas_commons))) + 6)
            for query in clase.consultas_commons:
                if len(candidatos) >= faltan * 2 + 6:
                    break
                params = urllib.parse.urlencode({
                    "action": "query",
                    "format": "json",
                    "generator": "search",
                    "gsrnamespace": "6",
                    "gsrsearch": f"filetype:bitmap {query}",
                    "gsrlimit": str(min(50, por_query)),
                    "prop": "imageinfo",
                    "iiprop": "url|extmetadata|mime",
                    "iiurlwidth": "320",
                })
                url = f"https://commons.wikimedia.org/w/api.php?{params}"
                try:
                    req = urllib.request.Request(url, headers={"User-Agent": ua})
                    with urllib.request.urlopen(req, timeout=20) as resp:
                        payload = json.loads(resp.read().decode("utf-8"))
                except Exception as exc:
                    print(f"[commons] Aviso en consulta '{query}': {exc}")
                    continue

                pages = (payload.get("query") or {}).get("pages") or {}
                for page in pages.values():
                    titulo_raw = str(page.get("title", "")).strip()
                    titulo_norm = titulo_raw.lower().replace("_", " ")
                    if not titulo_norm or titulo_norm in vistos_titulos:
                        continue
                    if clase.clave != "NO_VALIDO" and any(bad in titulo_norm for bad in PALABRAS_NO_FOTO):
                        continue
                    info = (page.get("imageinfo") or [{}])[0]
                    mime = info.get("mime", "")
                    thumb = info.get("thumburl") or info.get("url")
                    if not thumb or mime not in ("image/jpeg", "image/png", "image/webp"):
                        continue
                    ext_meta = info.get("extmetadata") or {}
                    licencia = ((ext_meta.get("LicenseShortName") or {}).get("value") or "").strip()
                    if licencia and not any(tag in licencia.upper() for tag in ("CC", "PUBLIC DOMAIN", "PD", "ZERO")):
                        continue
                    vistos_titulos.add(titulo_norm)
                    candidatos.append((clase.clave, thumb, licencia, titulo_raw))

            if candidatos:
                with ThreadPoolExecutor(max_workers=2) as pool:
                    for res in pool.map(_bajar_miniatura, candidatos):
                        if res is None or len(seleccion) >= por_clase:
                            continue
                        sha = res.pop("_sha")
                        if sha in vistos_sha:
                            continue
                        vistos_sha.add(sha)
                        seleccion.append(res)

        registros.extend(seleccion)
        todos_cacheados.extend(seleccion)
        print(f"[commons] {clase.clave:<26} -> {len(seleccion)} fotos reales listas (0 fuga examen)")

    index_path.write_text(json.dumps(todos_cacheados, ensure_ascii=False, indent=2), encoding="utf-8")
    return registros


def ingerir_carpeta_local(carpeta: Path, aumentos: int, seed: int) -> list[dict[str, Any]]:
    """
    Ingesta una carpeta local organizada en subcarpetas por clase (ej. carpeta/BACHE/*.jpg)
    y genera `aumentos` variaciones por fotografía manteniendo el mismo `grupo_origen`.
    """
    DATASET_DIR.mkdir(parents=True, exist_ok=True)
    registros: list[dict[str, Any]] = []
    for sub in sorted(carpeta.iterdir()):
        if not sub.is_dir():
            continue
        clave = sub.name.upper()
        if clave not in CLASE_POR_CLAVE:
            print(f"[local] Subcarpeta ignorada (no está en taxonomía): {sub.name}")
            continue
        for img_path in sorted(sub.glob("*")):
            if img_path.suffix.lower() not in (".jpg", ".jpeg", ".png", ".webp"):
                continue
            sha = hashlib.sha256(img_path.read_bytes()).hexdigest()[:12]
            grupo = f"local_{sha}"
            im = Image.open(img_path).convert("RGB")
            base_out = DATASET_DIR / f"loc_{clave.lower()}_{sha}_00.jpg"
            im.resize((256, 192), Image.Resampling.BILINEAR).save(base_out, format="JPEG", quality=86)
            registros.append({
                "id": f"{grupo}_00",
                "ruta": str(base_out.relative_to(ROOT)),
                "etiqueta_semilla": clave,
                "fuente": "local_real",
                "grupo_origen": grupo,
            })
            for k in range(1, aumentos + 1):
                aug = aumentar_foto_real(im, k, seed)
                aug_out = DATASET_DIR / f"loc_{clave.lower()}_{sha}_{k:02d}.jpg"
                aug.save(aug_out, format="JPEG", quality=84)
                registros.append({
                    "id": f"{grupo}_{k:02d}",
                    "ruta": str(aug_out.relative_to(ROOT)),
                    "etiqueta_semilla": clave,
                    "fuente": "local_aumentada",
                    "grupo_origen": grupo,
                })
    return registros


def generar_dataset_sintetico(por_clase: int, seed: int) -> list[dict[str, Any]]:
    DATASET_DIR.mkdir(parents=True, exist_ok=True)
    registros: list[dict[str, Any]] = []
    for clase in CLASES_VISUALES:
        for i in range(por_clase):
            sample_seed = seed + clase.indice * 100_000 + i * 97 + 17
            im = sintetizar_escena(clase.clave, i, sample_seed)
            gid = f"syn_{clase.clave.lower()}_{i:04d}"
            fpath = DATASET_DIR / f"{gid}.jpg"
            im.save(fpath, format="JPEG", quality=84)
            registros.append({
                "id": gid,
                "ruta": str(fpath.relative_to(ROOT)),
                "etiqueta_semilla": clase.clave,
                "fuente": "sintetica_dominio_aleatorizado",
                "grupo_origen": gid,
            })
    return registros


def main() -> None:
    parser = argparse.ArgumentParser(description="Generador y recolector de cientos de fotos para destilación visual.")
    parser.add_argument("--por-clase", type=int, default=60, help="Fotos sintéticas por cada una de las 11 clases (60 => 660 fotos).")
    parser.add_argument("--descargar-commons", type=int, default=0, help="Fotos reales por clase a descargar de Wikimedia Commons.")
    parser.add_argument("--carpeta-local", type=str, default="", help="Carpeta local con subcarpetas por clase.")
    parser.add_argument("--aumentos", type=int, default=5, help="Aumentaciones fotométricas por cada foto real.")
    parser.add_argument("--seed", type=int, default=20261215)
    args = parser.parse_args()

    OUT_BASE.mkdir(parents=True, exist_ok=True)
    registros: list[dict[str, Any]] = []

    if args.por_clase > 0:
        syn = generar_dataset_sintetico(args.por_clase, args.seed)
        registros.extend(syn)
        print(f"[dataset] Generadas {len(syn)} fotos sintéticas ({args.por_clase} x {len(CLASES_VISUALES)} clases).")

    if args.descargar_commons > 0:
        cm = descargar_wikimedia_commons(args.descargar_commons)
        # También generamos aumentaciones agrupadas de las fotos reales descargadas
        for item in list(cm):
            im = Image.open(ROOT / item["ruta"]).convert("RGB")
            for k in range(1, min(args.aumentos, 4) + 1):
                aug = aumentar_foto_real(im, k, args.seed)
                aug_path = DATASET_DIR / f"{item['id']}_aug{k:02d}.jpg"
                aug.save(aug_path, format="JPEG", quality=84)
                cm.append({
                    "id": f"{item['id']}_aug{k:02d}",
                    "ruta": str(aug_path.relative_to(ROOT)),
                    "etiqueta_semilla": item["etiqueta_semilla"],
                    "fuente": "wikimedia_commons_aumentada",
                    "grupo_origen": item["grupo_origen"],
                })
        registros.extend(cm)

    if args.carpeta_local:
        loc_path = Path(args.carpeta_local)
        if loc_path.exists() and loc_path.is_dir():
            loc = ingerir_carpeta_local(loc_path, args.aumentos, args.seed)
            registros.extend(loc)
            print(f"[dataset] Ingeridas {len(loc)} fotos desde {args.carpeta_local}.")
        else:
            print(f"[dataset] Carpeta local opcional '{args.carpeta_local}' no existe aún; continuando con Commons + sintéticas.")

    with MANIFEST_PATH.open("w", encoding="utf-8") as f:
        for r in registros:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")

    print(f"[dataset] Total en manifest: {len(registros)} fotografías -> {MANIFEST_PATH}")


if __name__ == "__main__":
    main()
