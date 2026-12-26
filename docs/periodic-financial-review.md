# Revisión financiera periódica y guiada

La revisión periódica reúne en un recorrido explícito el resumen de un periodo, la comparación temporal y los hallazgos que merece la pena comprobar. Está disponible en **Revisión financiera** y se genera bajo demanda; no crea tareas en segundo plano ni envía notificaciones. La fecha de referencia elige el periodo. Una vez generado, la pantalla muestra el contexto y los puntos que necesitan atención antes del resumen financiero.

Desde el balance del Resumen, **Revisar el mes** prepara la revisión de ese mes. Tras generarla, los pasos mensuales permiten abrir los movimientos sin categoría, comprobar qué quedó fuera por falta de conversión y abrir el informe con las fechas revisadas. Si cambias el periodo, genera la revisión de nuevo para habilitar las acciones del nuevo mes.

## Periodos y fecha de corte

- **Semanal:** semana natural de lunes a domingo para la fecha de referencia.
- **Mensual:** mes natural de la fecha de referencia.
- Si el periodo incluye hoy, el corte termina en la fecha actual y el informe queda identificado como incompleto. El cierre futuro no se anticipa ni se rellenan días sin datos.
- **Semanal:** compara los mismos días de lunes-domingo de la semana anterior. **Mensual:** compara el mes natural anterior; si el mes actual todavía está incompleto, compara el mismo tramo de días del mes anterior, limitado al último día disponible de ese mes. En ambos casos se muestra el rango exacto y no se extrapolan días.
- Las fechas se interpretan como fechas civiles ISO (YYYY-MM-DD) en la zona IANA del navegador (por ejemplo, Europe/Madrid), que se valida y se devuelve en el informe para que el corte, el look-ahead de compromisos y la fecha de referencia coincidan cerca de medianoche. Las llamadas sin zona explícita usan UTC; la API rechaza zonas inválidas y fechas futuras.

## Cálculos y procedencia

La API reutiliza generateIntelligenceData, finance-core.calculateSummary y la misma preferencia global activa de ámbito de cuentas y divisa que el dashboard y los informes. El usuario ve en el informe el periodo exacto, fecha de corte, divisa y etiqueta del ámbito que se aplicaron.

El resumen incluye ingresos, gastos, ahorro neto, tasa de ahorro cuando hay ingresos positivos, movimientos sin conversión y advertencias de calidad. La comparación anterior vuelve a calcularse desde las transacciones del ámbito y las tasas configuradas; no suma monedas incompatibles ni convierte importes desconocidos a cero.

El listado de acciones procede de hallazgos versionados del centro de inteligencia (#68) y de las reglas de anomalías (#69): variaciones entre periodos, anomalías, movimientos sin clasificar, desviaciones presupuestarias cuando se cumplen sus requisitos, objetivos, compromisos manuales y posibles recurrencias. Cada punto conserva su evidencia, regla, confianza, prioridad explicada, impacto conocido o desconocido y destino de navegación.

Los hallazgos de variación de ingresos o gastos comparan con un periodo anterior de la misma duración. Cada hallazgo muestra sus propias fechas e importes; su referencia puede incluir días distintos de los del mes natural anterior que usa el resumen. **Abrir detalle** lleva a Informes con las fechas del hallazgo. El enlace conserva esas fechas al volver a abrirlo y usa las cuentas configuradas en ese momento.

Las desviaciones de presupuesto solo se presentan cuando los datos de Actual permiten una comparación válida: mes natural completo y cerrado, todas las cuentas y coincidencia de divisa con el presupuesto. Si faltan tasas, hay movimientos sin conversión, el periodo está incompleto o un proveedor no devuelve datos verificables, la API añade advertencias y no inventa cifras.

La confianza (observed, estimated, candidate, suggestion) distingue hechos observados de proyecciones y candidatos. La prioridad (low, medium, high) ordena la revisión; no expresa probabilidad ni certeza. El impacto queda como desconocido si no se puede calcular.

## Decisiones y persistencia

Cada revisión tiene un ID, frecuencia, fechas, fecha de generación, divisa, ámbito y referencias a los hallazgos. Un punto puede marcarse como **revisado** o **aplazado** (siete días desde la interfaz). La revisión se completa cuando no quedan elementos pendientes. Puedes volver a generar el mismo periodo desde el selector. Si el cálculo falla, la revisión anterior sigue disponible con sus fechas y cuentas.

Las decisiones de una revisión anterior se reaplican al regenerar solo cuando coinciden el periodo, divisa, modo y huella del conjunto de cuentas, identificador específico del hallazgo y huella completa de evidencia. Si cambia materialmente la evidencia, el punto vuelve a quedar pendiente. Los aplazamientos vencidos también vuelven a quedar pendientes. Así no se arrastra una decisión antigua sobre un hallazgo que ya cambió.

Cada hallazgo expone tres referencias distintas: `findingId` identifica el hallazgo dentro de su periodo; `identityKey` (hash estable de tipo, regla/entidad y ámbito de cuentas) permite reconocer el mismo hallazgo conceptual entre periodos; y `evidenceFingerprint` resume la evidencia comparable sin incluir límites de calendario. La huella completa `fingerprint` sigue incluyendo el periodo y toda la evidencia, y se usa para decidir si una acción puede reaplicarse al regenerar ese mismo periodo. Los historiales v1 anteriores, que no contienen las dos nuevas huellas, siguen siendo legibles y sus decisiones del mismo periodo se conservan. Si la última revisión comparable todavía es de ese formato legado, se omite temporalmente la comparación entre periodos y se muestra una advertencia: no se clasifican sus hallazgos como nuevos, repetidos o ausentes sin una identidad demostrable. La comparación vuelve a estar disponible desde que exista una revisión anterior generada con las nuevas huellas.

La pantalla compara además la última revisión anterior del mismo tipo, divisa y ámbito por `identityKey`: hallazgos nuevos, repetidos, con evidencia cambiada y que ya no aparecen. Una repetición con distinta `evidenceFingerprint` se cuenta como evidencia modificada. La comparación es de metadatos, no de snapshots financieros; no se guardan importes históricos ni movimientos duplicados.

El almacén periodic-reviews.json reside en la partición del presupuesto activo en `APP_STATE_DIR` y usa esquema versionado (version: 1), validación estricta, límite de tamaño, escritura atómica, permisos locales restrictivos y serialización de escrituras concurrentes. Guarda únicamente fechas, IDs/tipos/huellas de hallazgos, estado, divisa, etiqueta de ámbito y una huella SHA-256 truncada del conjunto de cuentas. No conserva una lista de IDs o nombres de cuentas; la etiqueta del ámbito es la que devuelve el análisis. No guarda movimientos, importes transaccionales, descripciones, evidencia completa ni conversaciones. No es una fuente financiera ni permite modificar Actual Budget.

## IA, privacidad y límites

La revisión funciona sin Ollama y esta primera versión es determinista de extremo a extremo. La IA local no calcula métricas, genera prioridades ni decide acciones. No se envían datos financieros a servicios externos, no se usa telemetría y el flujo no realiza pagos, cambios de presupuesto, clasificación automática, asesoramiento de inversión/fiscal/crédito ni notificaciones push/OS.

La IA local de explicación del centro de inteligencia sigue siendo opcional y separada; el informe de revisión no depende de ella. Una caída o desactivación de Ollama no debe impedir generar, consultar ni completar una revisión.

## API local

- GET /api/v1/reviews/periodic: historial local versionado.
- POST /api/v1/reviews/periodic con { "periodType": "weekly" | "monthly", "anchorDate": "YYYY-MM-DD" }: genera el informe, su periodo, corte, resumen, comparación, hallazgos y limitaciones.
- PATCH /api/v1/reviews/periodic/:reviewId/items con { "findingId": "...", "status": "reviewed" | "postponed", "postponedUntil": "YYYY-MM-DD", "timeZone": "Europe/Madrid" }: actualiza un punto. La zona IANA es opcional y por defecto UTC; la interfaz envía la misma zona del navegador usada al generar la revisión. Los aplazamientos se validan entre la fecha civil actual de esa zona y los próximos 90 días.

Las rutas validan el esquema de entrada, no devuelven contenido sensible de errores internos y operan sobre el repositorio de lectura y los almacenes propios de Personal Budget. Generar o actualizar una revisión no invoca mutaciones del adaptador de Actual.

## Backup y restauración

periodic-reviews.json se escribe junto al resto del estado propio de la partición y está incluido en el manifiesto del backup unificado. Puedes crear una copia desde Configuración cuando la creación supervisada esté disponible. Para crear una copia mediante comando o restaurar datos, detén Personal Budget y sigue la [guía de copias y restauración](backup-restore.md). Este almacén no contiene secretos, claves, conversaciones ni transacciones duplicadas; no subas el archivo ni la copia cifrada a Git.
