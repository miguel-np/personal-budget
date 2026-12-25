# Objetivos de ahorro y compromisos futuros

La sección **Objetivos** complementa Planificación con metas de ahorro y una agenda mensual. La funcionalidad es local-first: los objetivos y compromisos se almacenan en el fichero local planning-data.json dentro de ACTUAL_DATA_DIR, fuera de las tablas de Actual Budget. El mismo almacén conserva las deudas manuales del [planificador de amortización](debt-planner.md). No hay pagos automáticos, importación silenciosa de compromisos ni escritura de movimientos al crear, editar, pausar o borrar un objetivo.

## Funciones incluidas

- Tus objetivos aparecen primero y se pueden filtrar por estado. Abre «Crear objetivo de ahorro» para indicar el importe, ahorro inicial, aportación mensual y fecha límite.
- Los supuestos de ingreso y gasto son opcionales. Si se dejan vacíos, la proyección usa la mediana del historial local de los últimos doce meses naturales.
- Comparador de escenario personalizado por objetivo: permite probar otra aportación e ingresos/gastos alternativos contra el objetivo guardado; la simulación es efímera y no modifica el registro. Si cambian las condiciones de la planificación, se descarta el resultado anterior, se conservan los importes introducidos y debes comparar de nuevo.
- Compromisos manuales puntuales o recurrentes (mensuales, trimestrales y anuales), con fecha ancla, importe, entrada/salida y notas. Se pueden editar, pausar, reanudar y borrar.
- Agenda con vistas de lista y calendario, generadas desde el mismo conjunto de elementos. La interfaz distingue compromisos manuales, movimientos futuros ya registrados en Actual y candidatos recurrentes no confirmados. Los importes de la agenda conservan su propia divisa; durante el cambio de mes no se muestran datos del mes anterior.
- El Asistente permite consultar una meta activa compatible con las cuentas y la divisa vigentes, sin modificarla. Si el efectivo disponible limita alguna aportación en la proyección, indica el primer mes y distingue la aportación prevista de la estimada. No es una aportación registrada ni una garantía. Para probar otra aportación, utiliza el escenario personalizado en Objetivos.
- Resumen de objetivos en el dashboard, tabla mensual por objetivo, avisos de alcanzabilidad y acción explícita para borrar la planificación local.

## Modelo y seguridad de almacenamiento

La API valida y versiona el fichero (versión 4), limita el número de objetivos, compromisos y deudas, y el tamaño máximo de los datos. Las escrituras utilizan archivo temporal exclusivo y renombrado atómico. El fichero y directorio se crean con permisos restrictivos (0600/0700 cuando el sistema de archivos los admite). Las mutaciones se serializan dentro del proceso para evitar pérdidas por escrituras concurrentes.

Los importes persistidos son enteros en unidades monetarias menores (por ejemplo, céntimos); las fechas son fechas civiles YYYY-MM-DD. Cada objetivo y compromiso guarda la divisa de análisis y una referencia al ámbito de cuentas vigentes al crearlo o editarlo. Si cambia la divisa o el ámbito global, se avisa y el registro se excluye de las proyecciones hasta que el usuario lo edite para confirmar el nuevo contexto. No se mezclan divisas diferentes ni se infiere una tasa de cambio.

La ruta POST /api/v1/planning/reset exige el literal de confirmación DELETE_PLANNING_DATA y elimina objetivos, compromisos y deudas locales; no restablece preferencias de la aplicación ni borra datos de Actual.

## Versión del almacén

El fichero `planning-data.json` utiliza la versión 4. La migración conserva objetivos, compromisos y deudas existentes: la versión 1 no tenía deudas; las deudas de la versión 2 reciben un calendario de APR vacío; las deudas de las versiones 2 y 3 reciben una lista vacía de cargos capitalizados. La primera escritura posterior persiste el formato actual de forma atómica.

## Cómo interpretar las proyecciones

- El historial se calcula con finance-core, sobre el ámbito de cuentas seleccionado y después de convertir los movimientos que dispongan de una tasa aplicable. La API conserva avisos de importes no convertidos.
- Se incluyen doce meses naturales, incluso los meses sin movimientos, que cuentan como cero para la mediana. Se excluyen traspasos internos y el libro normalizado evita contar el padre y las partes de un movimiento dividido a la vez.
- La aportación empieza en el siguiente mes natural completo. El flujo mensual parte de la mediana observada (o de los supuestos que indique el usuario), ajustada por los compromisos manuales activos que coincidan en divisa y ámbito.
- La aportación efectiva de cada mes no supera ni la aportación deseada ni el efectivo estimado disponible después de compromisos. Se calcula también una capacidad máxima teórica sin comprometer todo el efectivo a otros usos; no representa dinero reservado ni garantiza el resultado.
- La aportación mensual necesaria para cerrar la brecha se estima como el importe pendiente dividido entre los meses disponibles, redondeado al alza en unidades menores. Si no quedan meses completos, se informa como no calculable salvo que el objetivo ya esté alcanzado.
- No se aplica interés, rentabilidad, inflación ni cambio automático de supuestos. Los candidatos de recurrencia no se suman al flujo ni se convierten en compromisos sin confirmación manual.
- Los movimientos futuros ya registrados en Actual se muestran identificados como movimientos reales. No se duplican automáticamente como compromiso manual ni se suman por separado a la proyección, que utiliza el historial mensual y los compromisos manuales; revisa posibles duplicados antes de añadir un compromiso que ya esté registrado como transacción.

Las cifras son estimaciones deterministas, no asesoramiento financiero ni garantía de que haya efectivo disponible. La barra representa el ahorro inicial registrado, que no se verifica contra una cuenta concreta. El porcentaje estimado para la fecha objetivo figura por separado y no implica que la meta ya se haya alcanzado. La fecha de cálculo identifica cuándo se obtuvo la estimación y es distinta de la fecha en que quieres alcanzar la meta. Si no está disponible, se indica sin sustituirla por la fecha actual.

## Agenda y API

- GET /api/v1/planning?month=YYYY-MM: devuelve ámbito/divisa, estimación histórica, objetivos con proyecciones/avisos, compromisos y elementos de agenda para el mes. Cuando se desconoce la divisa de origen de un candidato recurrente, el elemento conserva su fecha y origen, con `currency: null`. Su `amountMinor` no se debe interpretar como un importe en la divisa de análisis; la interfaz lo oculta hasta conocer la divisa.
- POST /api/v1/planning/goals, PUT /api/v1/planning/goals/:id, PATCH /api/v1/planning/goals/:id/status, DELETE /api/v1/planning/goals/:id.
- POST /api/v1/planning/goals/:id/simulate: calcula otro escenario con aportación/ingreso/gasto explícitos sin persistirlo.
- POST /api/v1/planning/commitments, PUT /api/v1/planning/commitments/:id, PATCH /api/v1/planning/commitments/:id/status, DELETE /api/v1/planning/commitments/:id.
- Al crear o editar un compromiso, `expectedContext` es opcional: permite comprobar la divisa y el ámbito de cuentas del borrador antes de guardar. Si ya no coinciden con la configuración activa, la API devuelve 409 y no guarda el compromiso.
- POST /api/v1/planning/reset: requiere confirmación exacta.

## Copias de seguridad

**`planning-data.json` está incluido en el backup cifrado unificado** mediante la whitelist `APP_STATE_FILE_NAMES` de `scripts/backup-restore.ts`. Se respalda junto con el volumen de Actual y el resto de almacenes explícitos de Personal Budget. La copia sigue siendo local: conserva la clave de cifrado separada, verifica el resultado y realiza un ensayo de restauración en una instancia sintética antes de depender de ella. No subas el fichero local al repositorio ni a un servicio externo.

## Planificador conversacional

La capa conversacional de #70 reutiliza este almacenamiento y el motor de proyección, pero no persiste cambios. Puede seleccionar un objetivo existente compatible y probar aportaciones o gastos hipotéticos; un objetivo nuevo se presenta como hipótesis y no se crea en `planning-data.json`. Los compromisos reales y guardados permanecen intactos. Para guardar o modificar objetivos y compromisos, el usuario debe usar las acciones separadas de esta sección y revisar la previsualización disponible.
