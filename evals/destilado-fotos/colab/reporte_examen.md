# Examen de fotos (Colab)

Fotos en el examen: 302 (limpio para todos los modelos: 248)

El subconjunto apartado_wikimedia estuvo en el entrenamiento del modelo actual del repositorio, así que
la columna Limpio (sin ese subconjunto) es la única comparación justa con él.

| Modelo | Tamaño | Limpio | IC 95% | Total | Dependencia | p50 CPU |
|---|---|---|---|---|---|---|
| actual_repo | 4.1 MB | 24.6% | 19.7–30.3% | 37.1% | 39.4% | 18.5 ms |
| distilled-efficientnet_b0.int8 | 4.7 MB | 52.4% | 46.2–58.6% | 47.7% | 48.0% | 68.0 ms |
| distilled-efficientnet_b0 | 15.3 MB | 56.9% | 50.6–62.9% | 57.3% | 58.9% | 62.8 ms |

McNemar contra el modelo actual sobre el examen limpio (p < 0.05 = diferencia real):

- distilled-efficientnet_b0.int8: acierta solo el nuevo 88, solo el actual 19, p = 0.0
- distilled-efficientnet_b0: acierta solo el nuevo 94, solo el actual 14, p = 0.0

Por subconjunto:

| Modelo | apartado_inaturalist | apartado_rdd2022 | apartado_taco | apartado_wikimedia | banco_commons | banco_trampas | celaya |
|---|---|---|---|---|---|---|---|
| actual_repo | 60.0% (n=35) | 8.1% (n=37) | 17.6% (n=17) | 94.4% (n=54) | 58.8% (n=17) | 100.0% (n=3) | 15.1% (n=139) |
| distilled-efficientnet_b0.int8 | 74.3% (n=35) | 73.0% (n=37) | 23.5% (n=17) | 25.9% (n=54) | 52.9% (n=17) | 66.7% (n=3) | 44.6% (n=139) |
| distilled-efficientnet_b0 | 88.6% (n=35) | 73.0% (n=37) | 100.0% (n=17) | 59.3% (n=54) | 64.7% (n=17) | 100.0% (n=3) | 37.4% (n=139) |
