# Planificación: recurrentes, sugerencias y previsiones

La sección Planificación de la shell añade las mejoras P3: detección de pagos recurrentes, sugerencias de categoría para movimientos sin clasificar y simulaciones presupuestarias explicables. Todo el procesamiento permanece local y las cifras las calcula `finance-core`.

## Pagos recurrentes

`GET /api/v1/insights/recurring` detecta candidatos con señales deterministas: beneficiario normalizado, cuenta, categoría, divisa nativa, número de cargos (mínimo 3 por defecto), huecos entre fechas (cadencia semanal/quincenal/mensual/trimestral/anual) y similitud de importe (desviación máxima, 20 % por defecto). La ventana de cadencia por defecto es de 20–45 días; se requieren al menos tres fechas distintas para estimar un intervalo. Los cambios recientes de cadencia y la variación del intervalo se advierten, y las monedas incompatibles nunca se agregan ni se ordenan como si sus unidades fueran comparables.

La salida de cada candidato incluye:

- `signals`: explicación de la cadencia inferida y la estabilidad del importe.
- `warnings`: riesgos de falso positivo conocidos — abonos/reembolsos excluidos, fechas desplazadas, importes variables y agrupación por texto normalizado de nombres similares.
- `confidence: candidate_only`: un candidato no garantiza que el gasto se repita.

## Pequeños gastos y pagos recurrentes (#222)

`GET /api/v1/insights/small-expenses` analiza movimientos del periodo y ámbito de cuentas seleccionados. Su umbral predeterminado es 5 unidades principales de cada divisa (admite un `thresholdMajor` explícito); se convierte por separado a unidades menores según la precisión ISO de cada moneda. Cada grupo está particionado por beneficiario normalizado, cuenta, categoría y divisa nativa. No se convierte ni suma entre monedas y los movimientos sin divisa identificable se excluyen.

La respuesta separa cargos observados, abonos positivos que podrían ser reembolsos y neto observado. Incluye número de cargos, importes bruto/neto, media y rango de cargos, primeras/últimas fechas, evolución semanal/mensual/anual y un máximo de 25 identificadores de movimientos fuente por grupo (el resto se señala como truncado). La lista devuelve como máximo 50 grupos ordenados primero por divisa y después por gasto observado dentro de ella, y declara cuántos quedan fuera. El escaneo se limita a 100.000 movimientos por petición; si se supera, la API responde con un error acotado y pide reducir el periodo o el ámbito.

Los movimientos divididos se analizan a nivel de línea, heredando beneficiario/categoría del padre únicamente cuando la línea no aporta esos campos; el total del padre no se cuenta otra vez. Se excluyen traspasos, ingresos identificados por categoría y movimientos de importe cero. Los abonos positivos solo se presentan como posibles reembolsos cuando existe una agrupación de cargos con el mismo beneficiario, cuenta, categoría y divisa; requieren revisión manual y no se vinculan automáticamente a una compra.

La detección de recurrencias se comparte con `finance-core`, que ahora particiona también por cuenta, categoría y moneda nativa. Para inferir intervalo se requieren al menos tres fechas distintas y se advierte sobre importes variables o cambios de cadencia. El coste anual se muestra únicamente cuando hay al menos tres cargos, un intervalo de 5–400 días estable y desviación máxima de importe del 20 %; se calcula como importe medio × 365 / intervalo estimado en días. Es una anualización condicional del patrón observado, no una proyección ni un importe ya gastado. Los patrones que han cambiado o cuya evidencia es insuficiente permanecen como candidatos sin coste anual calculado.

La interfaz del Inicio muestra el periodo y las limitaciones, permite inspeccionar tendencias y navegar a los movimientos relacionados mediante ámbito de cuenta, categoría y beneficiario. Todas las rutas de análisis son de solo lectura y no crean ni editan movimientos, categorías, asignaciones presupuestarias ni compromisos. No se confirma ni cancela una suscripción a partir de estas señales. El contrato de Actual utilizado no expone una marca independiente de anulación/cancelación para cada movimiento, por lo que la aplicación no infiere ese estado.

Las métricas permanecen en la divisa nativa del movimiento. No se utiliza IA ni se transmiten descripciones o transacciones a servicios externos en este análisis.

## Sugerencias híbridas de categoría (reglas + IA local opcional)

`GET /api/v1/insights/category-suggestions` aplica siempre primero las reglas deterministas sobre el historial local de los últimos 12 meses. El beneficiario normalizado vota con sus movimientos previamente categorizados; se conserva el número de evidencias y la fecha más reciente. No se sugieren categorías de ingreso, y las reglas nunca aprenden ni se almacenan de forma implícita. Si las dos categorías más fuertes tienen exactamente el mismo número de votos y fecha de evidencia, la capa determinista se abstiene en lugar de decidir por orden alfabético.

La clasificación híbrida está **desactivada por defecto** y requiere activar ambas opciones explícitamente:

- `AI_ENABLED=true`
- `AI_CATEGORY_CLASSIFICATION_ENABLED=true`
- `OLLAMA_MODEL` con el nombre de un modelo ya instalado en el Ollama local.

`OLLAMA_BASE_URL` solo admite loopback. `AI_CATEGORY_CLASSIFICATION_INCLUDE_PAYEE=true` (por defecto) permite enviar al modelo local las etiquetas normalizadas de los beneficiarios pendientes; al establecerlo en `false`, no se invoca la IA de clasificación y la interfaz solicita una categoría manual. La configuración no habilita APIs remotas ni servicios externos.

### Orden de decisión, contexto y contrato

1. Las coincidencias de reglas con al menos dos movimientos históricos se mantienen como sugerencias deterministas y no se envían al modelo.
2. Solo se consideran como fallback las salidas de gasto sin categoría, sin traspaso y con beneficiario disponible que no tienen evidencia determinista suficiente. Los abonos/reembolsos reconocidos quedan excluidos.
3. Se procesa como máximo una tanda de 12 movimientos por petición; catálogos con más de 100 categorías no se envían al modelo. Los candidatos diferidos se indican en la respuesta y no se presentan como clasificados por IA.
4. El contexto de Ollama contiene únicamente referencias efímeras (`c1`…`c12`), IDs/nombres de categorías de gasto habilitadas y, si la opción lo permite, la etiqueta normalizada del beneficiario. No incluye IDs reales de movimiento, cuentas, importes, fechas, notas, filas históricas ni el lote financiero original. Las referencias efímeras no se registran como datos de usuario.
5. Se exige JSON estructurado con una referencia por candidato, `categoryId` del catálogo permitido o `null`, justificación breve y `uncertainty` cualitativa (`low`, `medium` o `high`). La API rechaza la respuesta entera si tiene referencias ausentes/duplicadas, forma inválida o una categoría no existente/no habilitada. Solo `low` con una categoría permitida puede producir una sugerencia de IA; el resto se representa como **sin sugerencia** y exige decisión humana. No se trata la etiqueta del modelo como probabilidad calibrada.
6. Un error de Ollama, el timeout, la cola saturada, el contexto excesivo o una respuesta inválida degradan a revisión manual; las sugerencias deterministas existentes siguen disponibles. Una petición de sugerencias no realiza escrituras.

El contrato distingue `source: rule_based | local_ai | none`, `confidence` de fuente, incertidumbre cualitativa y justificación. La UI de Planificación muestra la procedencia, permite editar/descartar y solo permite iniciar la previsualización cuando hay una categoría elegida. El guardado continúa usando la ruta de previsualización, baseline de concurrencia optimista, confirmación explícita, verificación de persistencia y resultado parcial inequívoco del flujo existente.

### Evaluación sintética y métricas

La prueba optativa `services/api/tests/local-ai-live-acceptance.test.ts` incluye etiquetas de comercio inventadas y resultados esperados (sin datos financieros personales) y obtiene la línea base ejecutando el `suggestCategories` real de `finance-core`. Contrasta las métricas de la base con el híbrido: **cobertura** = ejemplos con categoría asignada / total; **precisión** = asignaciones correctas / asignaciones realizadas; **tasa de falsos positivos** = casos etiquetados como ambiguos o sin categoría que reciben una asignación / casos ambiguos; **tasa de abstención** = ejemplos sin categoría aceptada / total. La evaluación marca como abstención toda respuesta inválida y solo cuenta las sugerencias de IA de incertidumbre baja y categoría permitida.

Con Ollama local ejecutándose y el modelo descargado, ejecuta:

```bash
PERSONAL_BUDGET_RUN_OLLAMA_ACCEPTANCE=1 OLLAMA_MODEL=qwen3:8b npm run test:ollama:acceptance
```

El test informa métricas agregadas y deltas por consola; no guarda prompts, ejemplos personales ni resultados fuera del proceso local. Es un ensayo de calidad sobre el modelo instalado, no una garantía de precisión universal. La métrica de tiempo y número de inferencias también se emite mediante la telemetría estructurada local existente, sin texto de prompts, categorías, beneficiarios ni importes.

## Confirmación con previsualización

`POST /api/v1/insights/categorize` acepta cambios por movimiento o en lote. Sin `commit` solo previsualiza; con `commit: true` escribe la categoría en Actual Budget a través del adaptador oficial. La API valida que la transacción pertenezca a una cuenta abierta del periodo y que la categoría sea de gasto. La interfaz permite editar la categoría, aplicar o descartar cada sugerencia y aplicar todas las visibles con confirmación explícita.

## Previsiones explicables

`POST /api/v1/forecasts/simulate` calcula escenarios hipotéticos sobre el historial local:

- `category_reduction`: reducción porcentual de una categoría de gasto (usa la mediana mensual de esa categoría).
- `income_change`: cambio porcentual del ingreso mensual (usa la mediana mensual del historial).

La previsión separa el gasto recurrente estimado (transacciones de candidatos recurrentes) del extraordinario/variable, proyecta cada mes del horizonte (1–60 meses) y devuelve `assumptions` (supuestos explícitos) y `warnings` (historial insuficiente, ingresos cero o irregulares, picos extraordinarios, horizonte sin datos). Mismos datos y parámetros producen el mismo resultado; la UI marca todo como **estimación, no garantía** y nunca crea ni edita movimientos reales.

## Planificador de deudas\n\nLa sección Planificación incluye el [planificador determinista de amortización](debt-planner.md). Registra condiciones introducidas manualmente, compara bola de nieve, avalancha e híbrida y mantiene las simulaciones fuera de Actual Budget. El importe adicional debe indicarlo explícitamente el usuario; la divisa de cada comparación es única.\n\n## Validación registrada (25-oct-2026)

- Candidato real detectado contra el presupuesto sintético: `supermercado`, 3 cargos, cadencia mensual de 30 días, importe medio estable.
- Sugerencia real aplicada: un movimiento sin categoría de `Supermercado` recibió `Comida` (2 evidencias); la previsualización no escribió y el commit dejó la categoría actualizada en Actual Budget.
- Previsión verificada: determinismo bit a bit entre llamadas idénticas, reducción del 10 % en `Comida` calculada sobre la mediana de la categoría (450 → 4500−450), avisos por historial de 2 meses y por horizonte sin datos.
- Pruebas de `finance-core`: importes variables, fechas desplazadas, reembolsos, nombres similares, cadencia semanal/anual, empates de categoría, ingresos cero, picos extraordinarios e historial insuficiente.

## Objetivos de ahorro y compromisos futuros

La nueva sección **Objetivos** añade objetivos de ahorro, aportaciones deseadas, supuestos de ingreso/gasto y compromisos manuales puntuales o recurrentes. La API persiste estos datos en un fichero local independiente de Actual Budget, y finance-core calcula el progreso y el flujo mensual estimado. La agenda combina la lista y el calendario con el mismo conjunto de elementos y etiqueta claramente los compromisos manuales, las operaciones futuras ya registradas y los candidatos recurrentes no confirmados.

Las proyecciones incluyen doce meses naturales (los meses vacíos cuentan como cero), excluyen traspasos, aplican únicamente compromisos activos de la misma divisa y ámbito de cuentas y limitan cada aportación al efectivo mensual estimado disponible. Los reembolsos con categoría de gasto reducen el gasto neto del mes (el gasto base estimado nunca es negativo); las devoluciones de ingresos reducen el ingreso neto. Los abonos positivos sin categoría no se clasifican automáticamente como ingresos ni como reembolsos. No se aplican intereses ni se escriben movimientos en Actual. Si cambia la divisa o el ámbito guardado, el registro requiere revisión explícita antes de ser proyectado.

El backup cifrado unificado de Personal Budget incluye planning-data.json mediante la whitelist de estado local; el backup del volumen de Actual por sí solo no contiene ese fichero, que se almacena en ACTUAL_DATA_DIR. Consulta [Objetivos de ahorro y compromisos futuros](planning-goals.md) y el [planificador de deudas](debt-planner.md) para los contratos, supuestos y límites.


## Planificador conversacional de ahorro (#70)

La sección Planificación incluye un planificador conversacional opcional. El usuario puede describir una meta, comparar aportaciones mensuales o comprobar el efecto de un gasto extraordinario sobre un objetivo existente. El flujo es una capa de entrada para las simulaciones deterministas; no sustituye a Objetivos ni a los formularios existentes.

### Flujo y contrato

- La UI envía únicamente el texto de la petición a `POST /api/v1/planning/conversation/preview`.
- La extracción local devuelve un objeto JSON estructurado: tipo de intención, objetivo existente opcional, importe y fecha objetivo, ahorro inicial, aportación, alternativas comparables, supuestos de ingresos/gastos y gasto extraordinario opcional.
- El modelo recibe la fecha actual, la divisa de análisis y como máximo 50 pares de identificador/nombre de objetivos activos compatibles. No recibe movimientos, descripciones bancarias, IDs de transacciones/cuentas, saldos, importes históricos, categorías, notas ni historial.
- Zod valida la respuesta estrictamente en el backend. Se rechazan propiedades adicionales, fechas no válidas, importes fuera de rango, divisas no compatibles, opciones insuficientes y referencias a objetivos no disponibles.
- Los campos ausentes o una pregunta ambigua producen `clarification_required`; no se completan con fechas, importes o divisas inventados.
- Los importes del modelo se tratan únicamente como entradas propuestas en unidades principales de la divisa. El backend aplica la precisión monetaria de `Intl.NumberFormat`, convierte a unidades menores y comprueba enteros seguros.
- El backend obtiene el historial de doce meses del ámbito actual, aplica conversiones locales ya configuradas y calcula con `estimatePlanningCashFlow` y `projectSavingsGoal`. El LLM no calcula cifras, porcentajes, viabilidad o fechas finales.
- Las simulaciones de aportaciones comparan varias llamadas deterministas a finance-core. Una prueba de gasto crea un compromiso efímero en memoria para el escenario, sin guardarlo.
- La respuesta identifica divisa, ámbito de cuentas, periodo histórico, meses con datos, número de movimientos, fuentes de ingresos/gastos, compromisos considerados, supuestos y advertencias.
- El endpoint no ofrece una operación de guardado. La creación o edición de un objetivo sigue siendo una acción independiente desde Objetivos, con su propio formulario y confirmación explícita.

### Seguridad, privacidad y degradación

El planificador requiere `AI_ENABLED=true`, un modelo instalado y Ollama en loopback. Si AI está desactivada o el runtime falla, el endpoint devuelve un error saneado y los formularios deterministas siguen disponibles. La extracción usa JSON Schema, temperatura cero, timeout, cola y límites de concurrencia ya compartidos por `LocalAiClient`. Prompts y respuestas no se registran; las métricas solo contienen resultado, duración y tamaño aproximado del contexto.

No se mezclan divisas. Si la petición especifica otra distinta de la divisa de análisis, se pide reformularla en la divisa actual; no se aplica una conversión futura implícita. Los objetivos pausados o cuyo ámbito/divisa haya cambiado no se simulan.

### Evaluación y pruebas

La suite sintética de CI cubre objetivo nuevo, comparación de varias aportaciones, gasto extraordinario, pregunta incompleta, IA desactivada, ausencia de escrituras en Actual y ausencia de cambios en objetivos/compromisos persistidos. Las pruebas de LocalAiClient verifican el contrato JSON Schema, la ausencia de datos de movimientos en el prompt y el rechazo de JSON mal formado.

Hay una aceptación opcional con Ollama real y prompts sintéticos versionados. Ejecuta `PERSONAL_BUDGET_RUN_PLANNING_AI_ACCEPTANCE=1 OLLAMA_MODEL=<modelo-local> npm run test:planning-ai:acceptance`. La evaluación informa exactitud de campos estructurados y recall de aclaraciones; no forma parte de CI porque requiere el modelo local y el hardware del usuario. Sus resultados deben registrarse por modelo, versión y entorno, y no representan cobertura lingüística universal.
