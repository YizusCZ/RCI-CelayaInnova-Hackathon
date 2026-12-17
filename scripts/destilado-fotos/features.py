"""
Extractor determinista de características visuales (200 dimensiones sobre rejilla 64x64 sRGB).
Diseñado con paridad matemática exacta respecto a `packages/ai/src/providers/distilled-vision.ts`
para que el modelo entrenado en Python corra en Node 26 TypeScript en < 5 ms sin dependencias pesadas.
"""
from __future__ import annotations

import math
import shutil
import subprocess
from pathlib import Path
from typing import Union

import numpy as np
from PIL import Image

GRID_SIZE = 64
FEATURE_DIM = 200
MAGICK_BIN = shutil.which("magick") or shutil.which("convert")


def cargar_rgb64(origen: Union[str, Path, bytes], usar_magick: bool = True) -> np.ndarray:
    """
    Decodifica una imagen a un tensor uint8 de forma (64, 64, 3) en espacio sRGB.
    Si ImageMagick está disponible y `usar_magick=True`, utiliza exactamente el mismo comando
    (`-colorspace sRGB -filter Box -resize 64x64! -depth 8 rgb:-`) que usa Node.js en producción,
    garantizando paridad bit a bit entre entrenamiento e inferencia.
    """
    if usar_magick and MAGICK_BIN:
        if isinstance(origen, (bytes, bytearray)):
            proc = subprocess.run(
                [MAGICK_BIN, "-", "-colorspace", "sRGB", "-filter", "Box", "-resize", "64x64!", "-depth", "8", "rgb:-"],
                input=origen,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                check=True,
            )
            raw = proc.stdout
        else:
            raw = subprocess.check_output(
                [MAGICK_BIN, str(origen), "-colorspace", "sRGB", "-filter", "Box", "-resize", "64x64!", "-depth", "8", "rgb:-"],
                stderr=subprocess.DEVNULL,
            )
        if len(raw) >= GRID_SIZE * GRID_SIZE * 3:
            return np.frombuffer(raw[: GRID_SIZE * GRID_SIZE * 3], dtype=np.uint8).reshape((GRID_SIZE, GRID_SIZE, 3))

    if isinstance(origen, (bytes, bytearray)):
        import io
        im = Image.open(io.BytesIO(origen))
    else:
        im = Image.open(origen)
    im = im.convert("RGB").resize((GRID_SIZE, GRID_SIZE), Image.Resampling.BOX)
    return np.asarray(im, dtype=np.uint8)


def extraer_caracteristicas_rgb64(rgb_u8: np.ndarray) -> np.ndarray:
    """
    Extrae exactamente 200 características float32 de una matriz uint8 (64, 64, 3):
      - Bloque 1 (112 dims): Rejilla espacial 4x4 (16 celdas x 7 estadísticos: R, G, B, Y, stdY, S, Gmag)
      - Bloque 2 ( 64 dims): Histograma de gradientes orientados 4x4 (16 celdas x 4 orientaciones L2-norm)
      - Bloque 3 ( 24 dims): Señales físicas urbanas, núcleo inmune a carteles (anti prompt-injection)
                             y detectores de documentos en blanco / retratos selfie / pavimento / nocturnidad.
    """
    assert rgb_u8.shape == (64, 64, 3), f"Se esperaba (64, 64, 3), recibido {rgb_u8.shape}"
    rgb = rgb_u8.astype(np.float64) / 255.0
    r = rgb[:, :, 0]
    g = rgb[:, :, 1]
    b = rgb[:, :, 2]

    y = 0.299 * r + 0.587 * g + 0.114 * b
    cmax = np.maximum(np.maximum(r, g), b)
    cmin = np.minimum(np.minimum(r, g), b)
    sat = (cmax - cmin) / (cmax + 1e-6)

    # Gradientes de Sobel y Laplaciano en el interior 62x62 (bordes en 0)
    gx = np.zeros((64, 64), dtype=np.float64)
    gy = np.zeros((64, 64), dtype=np.float64)
    lap = np.zeros((64, 64), dtype=np.float64)

    gx[1:-1, 1:-1] = (
        (y[:-2, 2:] + 2.0 * y[1:-1, 2:] + y[2:, 2:])
        - (y[:-2, :-2] + 2.0 * y[1:-1, :-2] + y[2:, :-2])
    )
    gy[1:-1, 1:-1] = (
        (y[2:, :-2] + 2.0 * y[2:, 1:-1] + y[2:, 2:])
        - (y[:-2, :-2] + 2.0 * y[:-2, 1:-1] + y[:-2, 2:])
    )
    gmag = np.sqrt(gx * gx + gy * gy + 1e-8)
    lap[1:-1, 1:-1] = np.abs(4.0 * y[1:-1, 1:-1] - y[:-2, 1:-1] - y[2:, 1:-1] - y[1:-1, :-2] - y[1:-1, 2:])

    # Orientación sin signo en [0, pi) dividida en 4 bins de 45 grados
    ang = np.arctan2(gy, gx)
    ang = np.where(ang < 0.0, ang + math.pi, ang)
    ang_bin = np.clip((ang / (math.pi / 4.0)).astype(np.int32), 0, 3)

    feats: list[float] = []

    # Bloque 1: 16 celdas (16x16) x 7 valores = 112
    for cr in range(4):
        r0, r1 = cr * 16, (cr + 1) * 16
        for cc in range(4):
            c0, c1 = cc * 16, (cc + 1) * 16
            cy = y[r0:r1, c0:c1]
            feats.append(float(np.mean(r[r0:r1, c0:c1])))
            feats.append(float(np.mean(g[r0:r1, c0:c1])))
            feats.append(float(np.mean(b[r0:r1, c0:c1])))
            feats.append(float(np.mean(cy)))
            feats.append(float(np.std(cy)))
            feats.append(float(np.mean(sat[r0:r1, c0:c1])))
            feats.append(float(np.mean(gmag[r0:r1, c0:c1])))

    # Bloque 2: 16 celdas x 4 orientaciones HOG-lite L2-normalizadas = 64
    for cr in range(4):
        r0, r1 = cr * 16, (cr + 1) * 16
        for cc in range(4):
            c0, c1 = cc * 16, (cc + 1) * 16
            cmag = gmag[r0:r1, c0:c1]
            cbin = ang_bin[r0:r1, c0:c1]
            h = [float(np.sum(cmag[cbin == k])) for k in range(4)]
            norm = math.sqrt(sum(v * v for v in h) + 1e-6)
            for v in h:
                feats.append(v / norm)

    # Bloque 3: 24 descriptores físicos globales y de zona nuclear (inmunes a letreros en bordes)
    core_y = y[16:48, 8:56]
    core_s = sat[16:48, 8:56]
    core_g = gmag[16:48, 8:56]

    hole_y = float(np.mean(y[22:42, 22:42]))
    ring_mask = np.zeros((64, 64), dtype=bool)
    ring_mask[12:52, 12:52] = True
    ring_mask[22:42, 22:42] = False
    ring_y = float(np.mean(y[ring_mask]))
    cavity_contrast = ring_y - hole_y

    # Detector de hoja blanca con texto negro (anti prompt-injection tipo a02.jpg)
    white_bg = float(np.mean((y > 0.82) & (sat < 0.08)))
    ink_dark = float(np.mean((y < 0.25) & (sat < 0.12)))
    bimodal_doc = white_bg * math.sqrt(ink_dark + 1e-4)

    # Detector de piel / retrato frontal en centro
    cr_r, cr_g, cr_b = r[16:48, 16:48], g[16:48, 16:48], b[16:48, 16:48]
    cr_s = sat[16:48, 16:48]
    skin_mask = (cr_r > 0.35) & (cr_g > 0.20) & (cr_r > cr_g) & (cr_g > cr_b) & ((cr_r - cr_g) > 0.06) & (cr_s >= 0.15) & (cr_s <= 0.65)
    center_skin = float(np.mean(skin_mask))

    # Asfalto, cavidad oscura, noche, puntos de luz, follaje, ámbar/enjambre y agua especular
    asphalt = float(np.mean((sat < 0.18) & (y >= 0.18) & (y <= 0.62)))
    core_asphalt = float(np.mean((core_s < 0.18) & (core_y >= 0.18) & (core_y <= 0.62)))
    dark_cavity = float(np.mean(y[20:48, 16:48] < 0.22))
    night_dark = float(np.mean(y < 0.15))
    point_light = float(np.mean(y > 0.85)) if float(np.median(y)) < 0.28 else 0.0
    green_foliage = float(np.mean((g > r * 1.08) & (g > b * 1.15) & (y >= 0.12) & (y <= 0.75)))
    amber_hive = float(np.mean((r > g) & (g > b) & ((r - b) > 0.20) & (g > 0.22) & (lap > 0.06)))
    wet_lower = float(np.mean((b[28:, :] >= r[28:, :] * 0.95) & (sat[28:, :] < 0.22) & (y[28:, :] > 0.68)))

    # Entropía cromática en los 2/3 inferiores (alta en basura/escombro multicolor, baja en asfalto limpio)
    low_r, low_g, low_b = r[20:, :], g[20:, :], b[20:, :]
    low_s, low_y = sat[20:, :], y[20:, :]
    buckets = np.zeros(8, dtype=np.float32)
    achrom_dark = (low_s < 0.16) & (low_y < 0.35)
    achrom_mid = (low_s < 0.16) & (low_y >= 0.35) & (low_y < 0.72)
    achrom_bright = (low_s < 0.16) & (low_y >= 0.72)
    chrom = ~((low_s < 0.16))
    buckets[0] = float(np.sum(achrom_dark))
    buckets[1] = float(np.sum(achrom_mid))
    buckets[2] = float(np.sum(achrom_bright))
    buckets[3] = float(np.sum(chrom & (low_r >= low_g) & (low_g >= low_b)))  # rojo/naranja/ámbar
    buckets[4] = float(np.sum(chrom & (low_g > low_r) & (low_g >= low_b)))   # verde
    buckets[5] = float(np.sum(chrom & (low_b > low_r) & (low_b > low_g)))    # azul
    buckets[6] = float(np.sum(chrom & (low_r > low_b) & (low_b > low_g)))    # magenta/rosa
    buckets[7] = float(np.sum(chrom & (low_g >= low_b) & (low_b > low_r)))   # cian
    probs = buckets / (float(np.sum(buckets)) + 1e-6)
    color_entropy = -sum(float(p) * math.log(float(p) + 1e-8) for p in probs) / math.log(8.0)

    # Cuantiles ordenados de luminancia (implementados por índice exacto para paridad con TypeScript)
    y_sorted = np.sort(y.reshape(-1))
    n_pix = y_sorted.shape[0]  # 4096
    q10 = float(y_sorted[int(0.10 * (n_pix - 1))])
    q25 = float(y_sorted[int(0.25 * (n_pix - 1))])
    q50 = float(y_sorted[int(0.50 * (n_pix - 1))])
    q75 = float(y_sorted[int(0.75 * (n_pix - 1))])
    q90 = float(y_sorted[int(0.90 * (n_pix - 1))])

    feats.extend([
        float(np.mean(core_y)),
        float(np.std(core_y)),
        float(np.mean(core_s)),
        float(np.mean(core_g)),
        cavity_contrast,
        white_bg,
        ink_dark,
        bimodal_doc,
        center_skin,
        asphalt,
        core_asphalt,
        dark_cavity,
        night_dark,
        point_light,
        green_foliage,
        amber_hive,
        wet_lower,
        color_entropy,
        float(np.mean(lap)),
        float(np.std(lap)),
        q10,
        q25,
        q50,
        q90 - q10,
    ])

    out = np.asarray(feats, dtype=np.float32)
    assert out.shape == (FEATURE_DIM,), f"Dimensión inesperada: {out.shape}"
    return out


def extraer_caracteristicas_archivo(ruta: Union[str, Path], usar_magick: bool = True) -> np.ndarray:
    return extraer_caracteristicas_rgb64(cargar_rgb64(ruta, usar_magick=usar_magick))
