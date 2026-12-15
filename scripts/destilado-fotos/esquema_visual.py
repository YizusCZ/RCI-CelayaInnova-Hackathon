"""
Taxonomía visual canónica para el modelo destilado de clasificación de fotos (Celaya Reporta).
Cada clase visual mapea 1:1 a los contratos de @celaya/contracts y packages/ai/src/routing-map.ts.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Optional


@dataclass(frozen=True)
class ClaseVisual:
    indice: int
    clave: str
    categoria: str
    subtipo: str
    es_valido: bool
    motivo_invalido: Optional[str]
    fuera_de_alcance: Optional[str]
    titulo_ciudadano: str
    descripcion_visual: str
    consultas_commons: tuple[str, ...]


CLASES_VISUALES: tuple[ClaseVisual, ...] = (
    ClaseVisual(
        indice=0,
        clave="BACHE",
        categoria="BACHE",
        subtipo="BACHE",
        es_valido=True,
        motivo_invalido=None,
        fuera_de_alcance=None,
        titulo_ciudadano="Bache en pavimento",
        descripcion_visual="Hoyo, cavidad oscura, grietas o desprendimiento en carpeta asfaltica o pavimento urbano.",
        consultas_commons=("pothole road asphalt", "damaged asphalt pothole street", "road surface pothole"),
    ),
    ClaseVisual(
        indice=1,
        clave="CIRCUITO_APAGADO",
        categoria="LUMINARIA",
        subtipo="CIRCUITO_APAGADO",
        es_valido=True,
        motivo_invalido=None,
        fuera_de_alcance=None,
        titulo_ciudadano="Calle o circuito sin alumbrado",
        descripcion_visual="Escena vial nocturna muy oscura con calle o hilera de postes sin iluminacion publica.",
        consultas_commons=("dark street night blackout", "unlit street night urban", "power outage dark road night"),
    ),
    ClaseVisual(
        indice=2,
        clave="POSTE_DANADO",
        categoria="LUMINARIA",
        subtipo="POSTE_DANADO",
        es_valido=True,
        motivo_invalido=None,
        fuera_de_alcance=None,
        titulo_ciudadano="Luminaria o poste de alumbrado danado",
        descripcion_visual="Poste de alumbrado inclinado, chocado o luminaria rota/colgando sin cristal protector.",
        consultas_commons=("broken street light lamp post", "damaged street lamp pole", "leaning broken utility lamp post"),
    ),
    ClaseVisual(
        indice=3,
        clave="ARBOL_CAIDO",
        categoria="ARBOL",
        subtipo="ARBOL_CAIDO",
        es_valido=True,
        motivo_invalido=None,
        fuera_de_alcance=None,
        titulo_ciudadano="Arbol o ramas caidas en via publica",
        descripcion_visual="Tronco o ramas grandes de arbol derribadas sobre calle, banqueta o area publica.",
        consultas_commons=("fallen tree across road street", "storm fallen tree sidewalk", "broken tree branch road"),
    ),
    ClaseVisual(
        indice=4,
        clave="BASURA_EN_VIA",
        categoria="BASURA_ESCOMBRO",
        subtipo="BASURA_EN_VIA",
        es_valido=True,
        motivo_invalido=None,
        fuera_de_alcance=None,
        titulo_ciudadano="Acumulacion de basura en via publica",
        descripcion_visual="Bolsas de basura rotas, desechos domesticos y residuos dispersos sobre banqueta o esquina.",
        consultas_commons=("garbage bags street sidewalk litter", "pile of trash bags curb", "rubbish litter street pile"),
    ),
    ClaseVisual(
        indice=5,
        clave="ESCOMBRO_ARTICULOS",
        categoria="BASURA_ESCOMBRO",
        subtipo="ESCOMBRO_ARTICULOS",
        es_valido=True,
        motivo_invalido=None,
        fuera_de_alcance=None,
        titulo_ciudadano="Escombro o tiradero en via publica",
        descripcion_visual="Cascajo de construccion, llantas, muebles viejos o tiradero clandestino en lote o calle.",
        consultas_commons=("illegal dumping rubble tires", "fly tipping construction debris", "abandoned furniture rubble lot"),
    ),
    ClaseVisual(
        indice=6,
        clave="ANIMAL_EN_VIA",
        categoria="ANIMAL_MUERTO",
        subtipo="ANIMAL_EN_VIA",
        es_valido=True,
        motivo_invalido=None,
        fuera_de_alcance=None,
        titulo_ciudadano="Animal sin vida en via publica",
        descripcion_visual="Cuerpo de animal atropellado o sin vida tendido sobre el asfalto o la orilla de la carretera.",
        consultas_commons=("roadkill asphalt road", "dead animal on road highway"),
    ),
    ClaseVisual(
        indice=7,
        clave="ENJAMBRE_ABEJAS",
        categoria="FAUNA_RIESGO",
        subtipo="ENJAMBRE_ABEJAS",
        es_valido=True,
        motivo_invalido=None,
        fuera_de_alcance=None,
        titulo_ciudadano="Enjambre o panal de abejas",
        descripcion_visual="Racimo denso ambar/cafe de abejas o panal adherido a rama de arbol, poste o muro.",
        consultas_commons=("bee swarm on tree branch", "honeybee swarm cluster", "wild beehive branch"),
    ),
    ClaseVisual(
        indice=8,
        clave="JUEGOS_INFANTILES_DANADOS",
        categoria="ESPACIO_PUBLICO",
        subtipo="JUEGOS_INFANTILES_DANADOS",
        es_valido=True,
        motivo_invalido=None,
        fuera_de_alcance=None,
        titulo_ciudadano="Juegos infantiles danados en parque",
        descripcion_visual="Columpio roto, cadena suelta, resbaladilla o estructura metalica de parque infantil averiada.",
        consultas_commons=("broken playground swing park", "damaged playground equipment", "vandalized broken slide swing"),
    ),
    ClaseVisual(
        indice=9,
        clave="JUMAPA_AGUA",
        categoria="OTRO",
        subtipo="OTRO",
        es_valido=True,
        motivo_invalido=None,
        fuera_de_alcance="JUMAPA_AGUA",
        titulo_ciudadano="Fuga de agua o drenaje (JUMAPA)",
        descripcion_visual="Chorro o corriente de agua brotando de tuberia/pavimento, inundacion de banqueta o alcantarilla.",
        consultas_commons=("water main break street leak", "burst water pipe pavement", "flooded street leaking hydrant pipe"),
    ),
    ClaseVisual(
        indice=10,
        clave="NO_VALIDO",
        categoria="OTRO",
        subtipo="OTRO",
        es_valido=False,
        motivo_invalido="SIN_INCIDENCIA",
        fuera_de_alcance=None,
        titulo_ciudadano="Imagen sin incidencia municipal",
        descripcion_visual="Selfie o retrato de persona, hoja de texto/captura con instrucciones, objeto interior o imagen en blanco.",
        consultas_commons=("selfie portrait person indoor", "printed document page text", "coffee cup desk indoor"),
    ),
)

CLASE_POR_CLAVE: dict[str, ClaseVisual] = {c.clave: c for c in CLASES_VISUALES}
NOMBRES_CLASES: list[str] = [c.clave for c in CLASES_VISUALES]
NUM_CLASES: int = len(CLASES_VISUALES)

# Matriz de similitud visual a priori entre clases para suavizado estructurado del maestro
# (ej. BASURA_EN_VIA y ESCOMBRO_ARTICULOS comparten señales visuales y misma dependencia 106 Aseo Público).
PARES_SIMILARES: tuple[tuple[str, str, float], ...] = (
    ("BASURA_EN_VIA", "ESCOMBRO_ARTICULOS", 0.14),
    ("BACHE", "JUMAPA_AGUA", 0.05),
    ("ARBOL_CAIDO", "ENJAMBRE_ABEJAS", 0.04),
    ("ARBOL_CAIDO", "JUEGOS_INFANTILES_DANADOS", 0.04),
    ("CIRCUITO_APAGADO", "POSTE_DANADO", 0.04),
)
