# Todos

## Estudios sobre la base de datos

Ideas propuestas para estudiar el comportamiento del precio y la operativa. Están pendientes de definir y priorizar; no implican una implementación ni descargas autorizadas.

### Comportamiento del precio

- [ ] Analizar qué ocurre después de un movimiento inicial, incluidos niveles alcanzados, orden y tiempo hasta alcanzarlos.
- [ ] Comparar la evolución según la hora y el tramo de sesión, especialmente premarket y apertura.
- [ ] Estudiar recuperaciones, nuevos máximos y continuación de la caída después de retrocesos de distinta magnitud.
- [ ] Analizar la distribución de máximos, mínimos y cierre, así como el tiempo hasta el máximo.
- [ ] Estudiar la relación entre volumen acumulado, velocidad del movimiento y evolución posterior, indicando la fuente y su cobertura.

### Similitud de gráficos

- [ ] Buscar ventanas históricas anteriores con una forma similar y mostrar sus gráficos y evolución posterior a distintos horizontes, con mediana, percentiles y movimientos favorables y adversos.
- [ ] Añadir filtros de contexto conocidos en el momento observado: hora, precio, movimiento previo, volumen y, cuando exista evidencia histórica utilizable, capitalización, float y noticias.
- [ ] Explorar automáticamente secuencias frecuentes y comprobar sus resultados en períodos posteriores.
- [ ] Empezar por una búsqueda sencilla de ventanas normalizadas; valorar Matrix Profile para motivos y anomalías, DTW para movimientos de distinta duración y SAX si hace falta agrupar o acelerar búsquedas.
- [ ] Conservar magnitud y volatilidad como contexto, y mostrar explícitamente cuando no existan suficientes precedentes comparables.

### Operativa personal

- [ ] Comparar el movimiento posterior a las entradas y salidas con el resultado real, sin asumir que una decisión retrospectiva era evidente o ejecutable.
- [ ] Comparar resultados por contexto de entrada: hora, subida previa, distancia al máximo, volumen y otras variables disponibles; incluir operaciones, sesiones y R histórico.
- [ ] Explorar la relación entre puntuaciones del diario, ejecución y resultados, sin presentar correlaciones como causalidad.

### Validación y datos

- [ ] Evaluar cronológicamente usando solo precedentes anteriores y sesiones posteriores no utilizadas para ajustar el estudio; comparar con una referencia sencilla.
- [ ] Controlar el solapamiento y la dependencia entre ventanas y operaciones de una misma sesión; mostrar cuántas sesiones y tickers sustentan cada resultado.
- [ ] Indicar el sesgo de selección de sesiones por operaciones o spikes, los huecos, las correcciones y las diferencias de cobertura entre fuentes. No presentar XNAS.BASIC o DIRECT.BASIC3 como una cinta SIP completa.
- [ ] Tratar el cierre anterior del registro de spikes como una observación de la fuente, no como un cierre oficial verificado independientemente. Mantener los datos desconocidos y estimados claramente identificados.
- [ ] Valorar un índice preparado por ventana y sesión con características, fuente y estado de calidad para buscar eficientemente y actualizar solo las sesiones modificadas.

### Primera versión propuesta

- [ ] Combinar movimiento inicial, búsqueda de precedentes similares y comparación con la operación real: elegir un momento de un gráfico, consultar casos anteriores parecidos y ver la distribución de sus desenlaces.
