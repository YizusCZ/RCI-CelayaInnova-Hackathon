"""
Puente entre el repositorio y Google Colab (solo biblioteca estándar).

  empaquetar  Crea dist/colab/celaya-colab-paquete.zip con lo mínimo que necesita el notebook:
              scripts del pipeline, etiquetas y fotos del corpus, banco de pruebas, fotos de Celaya
              revisadas y el modelo ONNX actual (para compararlo en el mismo examen).
              Súbelo a Google Drive en MyDrive/celaya-destilado/.

  instalar    Toma el zip que produce el notebook (salida-destilado-*.zip), elige el mejor modelo según el
              examen limpio, respalda el modelo actual en packages/ai/models/anteriores/ y lo reemplaza.
              Los reportes quedan en evals/destilado-fotos/colab/.

Uso:
  python3 scripts/destilado-fotos/colab_paquete.py empaquetar
  python3 scripts/destilado-fotos/colab_paquete.py instalar ~/Descargas/salida-destilado-20261216-1530.zip
  python3 scripts/destilado-fotos/colab_paquete.py instalar salida.zip --modelo distilled-efficientnet_b0.int8
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MODELS = ROOT / "packages" / "ai" / "models"
DESTINO_ONNX = MODELS / "distilled-mobilenetv3.onnx"   # nombre que espera DistilledVisionProvider
DESTINO_META = MODELS / "distilled-mobilenetv3.meta.json"


def empaquetar(salida: Path) -> None:
    salida.parent.mkdir(parents=True, exist_ok=True)
    archivos: list[Path] = [
        ROOT / "scripts/destilado-fotos/esquema_visual.py",
        ROOT / "scripts/destilado-fotos/worker_onnx.py",
        ROOT / "scripts/destilado-fotos/colab/pipeline_colab.py",
        ROOT / "evals/destilado-fotos/etiquetas_maestro.jsonl",
        ROOT / "evals/fotos-celaya/candidatas.jsonl",
        DESTINO_ONNX,
    ]
    for l in (ROOT / "evals/destilado-fotos/etiquetas_maestro.jsonl").read_text(encoding="utf-8").splitlines():
        if l.strip():
            archivos.append(ROOT / json.loads(l)["ruta"])
    archivos += [p for p in (ROOT / "evals/fotos").rglob("*") if p.is_file()]
    for l in (ROOT / "evals/fotos-celaya/candidatas.jsonl").read_text(encoding="utf-8").splitlines():
        f = json.loads(l) if l.strip() else None
        if f and f.get("particion") != "descartada":
            archivos.append(ROOT / f["ruta"])
    faltan = [p for p in archivos if not p.exists()]
    if faltan:
        print(f"Aviso: {len(faltan)} archivos no existen y se omiten (p. ej. {faltan[0].relative_to(ROOT)})")
    with zipfile.ZipFile(salida, "w", zipfile.ZIP_STORED) as z:  # JPEG y ONNX ya vienen comprimidos
        for p in dict.fromkeys(archivos):
            if p.exists():
                z.write(p, f"InnovaCelaya/{p.relative_to(ROOT)}")
    print(f"Paquete: {salida} ({salida.stat().st_size / 1e6:.1f} MB, {len(archivos) - len(faltan)} archivos)")
    print("Súbelo a Google Drive en MyDrive/celaya-destilado/ y abre el notebook en Colab.")


def instalar(zp: Path, modelo: str | None, tolerancia_int8: float) -> None:
    with zipfile.ZipFile(zp) as z:
        reporte = json.loads(z.read("reportes/reporte_examen.json"))
        candidatos = {n: r for n, r in reporte["modelos"].items() if n != "actual_repo"}
        if not candidatos:
            sys.exit("El zip no trae modelos nuevos evaluados")
        if modelo is None:
            # El mejor FP32 por examen limpio; su versión INT8 si no pierde más de `tolerancia_int8` puntos
            fp32 = {n: r for n, r in candidatos.items() if not n.endswith(".int8")}
            mejor = max(fp32 or candidatos, key=lambda n: (candidatos[n]["limpio_pct"], candidatos[n]["subtipo_pct"]))
            q = f"{mejor}.int8"
            if q in candidatos and candidatos[q]["limpio_pct"] >= candidatos[mejor]["limpio_pct"] - tolerancia_int8:
                mejor = q
            modelo = mejor
        if modelo not in candidatos:
            sys.exit(f"Modelo {modelo!r} no está en el reporte. Opciones: {', '.join(candidatos)}")
        r = candidatos[modelo]
        actual = reporte["modelos"].get("actual_repo")
        print(f"Elegido: {modelo} | examen limpio {r['limpio_pct']}% (IC95 {r['limpio_ic95']})"
              + (f" frente a {actual['limpio_pct']}% del modelo actual" if actual else ""))
        if actual and r["limpio_pct"] < actual["limpio_pct"]:
            print("Aviso: el modelo nuevo es PEOR que el actual en el examen limpio. Instala solo si sabes por qué.")
            if input("¿Instalar de todas formas? [s/N] ").strip().lower() != "s":
                sys.exit(1)

        base = modelo.removesuffix(".int8")
        sello = time.strftime("%Y%m%d-%H%M%S")
        respaldo = MODELS / "anteriores"
        respaldo.mkdir(parents=True, exist_ok=True)
        for p in (DESTINO_ONNX, DESTINO_META):
            if p.exists():
                shutil.copy2(p, respaldo / f"{p.stem}.{sello}{p.suffix}")
        DESTINO_ONNX.write_bytes(z.read(f"modelos/{modelo}.onnx"))
        meta = json.loads(z.read(f"modelos/{base}.meta.json"))
        meta["archivo_origen"] = f"{modelo}.onnx"
        meta["examen_colab"] = {k: r[k] for k in ("limpio_pct", "limpio_ic95", "subtipo_pct", "dependencia_pct", "latencia_ms_p50", "por_subconjunto")}
        DESTINO_META.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

        rep_dir = ROOT / "evals" / "destilado-fotos" / "colab"
        rep_dir.mkdir(parents=True, exist_ok=True)
        for n in z.namelist():
            if n.startswith("reportes/") and not n.endswith("/"):
                (rep_dir / Path(n).name).write_bytes(z.read(n))
    print(f"Instalado en {DESTINO_ONNX.relative_to(ROOT)} (respaldo en {respaldo.relative_to(ROOT)}/)")
    print(f"Reportes en {rep_dir.relative_to(ROOT)}/. Verifica con: npm test && npm run typecheck")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("empaquetar")
    e.add_argument("--salida", default=str(ROOT / "dist" / "colab" / "celaya-colab-paquete.zip"))
    i = sub.add_parser("instalar")
    i.add_argument("zip")
    i.add_argument("--modelo", default=None, help="Nombre del modelo en el reporte (sin .onnx)")
    i.add_argument("--tolerancia-int8", type=float, default=1.0, help="Puntos que se aceptan perder por usar INT8")
    a = ap.parse_args()
    if a.cmd == "empaquetar":
        empaquetar(Path(a.salida))
    else:
        instalar(Path(a.zip), a.modelo, a.tolerancia_int8)


if __name__ == "__main__":
    main()
