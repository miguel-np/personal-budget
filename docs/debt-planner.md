# Planificador determinista de amortización de deudas

El planificador permite registrar manualmente obligaciones y comparar calendarios de amortización. Los cálculos se realizan localmente en `packages/finance-core`; el resultado es una simulación informativa, no una orden de pago ni una garantía contractual.

## Datos que introduce el usuario

Cada deuda contiene un nombre, código de divisa de tres letras, saldo pendiente en unidades monetarias menores, APR nominal anual inicial y pago mínimo mensual. También admite hasta 600 cambios manuales de APR, cada uno con un mes efectivo `YYYY-MM` y un nuevo APR nominal anual entre 0 % y 1000 %. Se deben guardar en orden cronológico y no se permiten dos cambios en el mismo mes. Se pueden editar y archivar; una deuda archivada permanece almacenada, pero no participa en simulaciones hasta reactivarla.

El pago adicional mensual es un parámetro independiente de la cartera. Su valor inicial es cero y no se deduce del saldo de cuentas, de ingresos estimados ni de movimientos. El usuario debe decidir explícitamente qué importe puede destinar a la amortización.

Los registros se conservan en `planning-data.json`, junto a objetivos y compromisos. El almacén usa versión 4; los ficheros versión 1 se migran añadiendo una colección de deudas vacía, y los ficheros versión 2 conservan todas las deudas existentes añadiendo un calendario APR vacío. La primera escritura posterior conserva objetivos, compromisos y deudas y persiste el esquema actualizado. El fichero continúa incluido en el backup cifrado unificado de Personal Budget.

## Cargos únicos añadidos al saldo

Registra solo los cargos no incluidos en el saldo pendiente ni pagados aparte. Indica mes efectivo, importe positivo en la divisa de la deuda y, si ayuda a identificarlo, una descripción de hasta 160 caracteres. Se admiten hasta 600 cargos por deuda, con varios en el mismo mes. Editar o quitar un cargo no cambia Actual ni ejecuta pagos.

Los cargos anteriores al inicio se aplican en el primer mes simulado sin reconstruir intereses pasados. A partir de ahí, se aplican solo en su mes efectivo, antes de calcular el interés con el APR vigente. El calendario presenta el saldo inicial sin cargos, los cargos, el interés y el pago por separado. Un cargo posterior dentro del horizonte se sigue modelando aunque antes se haya llegado a saldo cero. No se modelan comisiones pagadas aparte, periódicas ni porcentuales.

El estado local v4 migra registros v1/v2/v3 conservando las condiciones previas; los cargos empiezan vacíos. CSV incluye el importe y el detalle por deuda y mes. Excel incluye cargos por mes, totales por deuda y una pestaña de detalle cuando hay cargos aplicados.

## Estrategias

- **Bola de nieve:** ordena las deudas por saldo pendiente ascendente.
- **Avalancha:** ordena por el APR vigente en el primer mes de la simulación, de mayor a menor.
- **Híbrida:** prioriza la deuda elegida expresamente por el usuario y continúa por el APR vigente al inicio de la simulación. No se calcula hasta que se selecciona esa deuda.

Los cambios de APR anteriores o coincidentes con el primer mes determinan el tipo vigente para el orden inicial. El orden de prioridad queda fijo durante ese escenario: no se reordena retroactivamente cuando cambia un APR más adelante. Los cambios futuros afectan al interés desde su mes efectivo.

Los empates se resuelven mediante reglas deterministas basadas en los datos iniciales y el identificador de deuda. Las tres estrategias parten de los mismos saldos, mínimos, divisa, mes inicial, horizonte e importe adicional.

Cada periodo mantiene un presupuesto fijo igual a la suma de los pagos mínimos iniciales más el importe adicional. Primero se suman los cargos capitalizados del mes y se aplica el interés, después se cubren los pagos mínimos de todas las deudas y, finalmente, se distribuye el presupuesto restante según la prioridad elegida. Cuando una deuda se liquida, la parte de su mínimo que queda libre se redistribuye durante ese mismo periodo.

## Modelo y redondeo

Los importes usan enteros en unidades monetarias menores. El APR se almacena en puntos básicos: 100 puntos básicos equivalen al 1 %. El interés mensual estimado de cada deuda se calcula sobre el saldo inicial más los cargos capitalizados aplicables, usando el APR vigente en ese mes:

```
interés = redondear_mitad_hacia_arriba((saldo_inicial + cargos_capitalizados) × APR_puntos_básicos / 120000)
```

El interés se redondea una vez por deuda y mes a la unidad monetaria menor; los empates se redondean hacia arriba. Se utiliza aritmética entera exacta para el cálculo y se rechazan resultados fuera del rango entero seguro. El calendario de resultados muestra el APR nominal realmente aplicado a cada deuda en cada mes.

El interés se añade al saldo antes de aplicar los pagos. Los pagos cubren primero el interés acumulado y después el principal. El último pago se limita al saldo pendiente. La fecha estimada de liquidación es el último día del mes simulado en el que el saldo alcanza cero.

La simulación limita la cartera a 50 deudas activas por cálculo y el horizonte a 600 meses. Si el saldo total no disminuye se devuelve un estado no convergente; si disminuye pero quedan importes pendientes al agotar el horizonte, se indica que el horizonte se ha agotado. También se advierte cuando un pago mínimo individual no cubre el interés mensual estimado.

## Divisas y límites contractuales

Una comparación incluye únicamente obligaciones activas de una misma divisa. Los importes en monedas diferentes no se convierten ni se agregan. El usuario puede ejecutar otra simulación seleccionando otra divisa.

Los cambios de APR son datos manuales aportados por el usuario; no se consultan Euríbor, índices oficiales, cotizaciones ni fuentes externas, y no se infieren cambios automáticamente. La cuota mínima permanece constante salvo que el usuario la edite. No se modelan comisiones pagadas aparte, periódicas o porcentuales, nuevas disposiciones, seguros, penalizaciones, impagos, reglas intramensuales ni fórmulas específicas de cada prestamista. Utiliza un APR nominal mensualizado; no reconstruye una TAE efectiva ni calcula el coste financiero exacto de un contrato. Las condiciones reales pueden diferir.

## Persistencia y API

- `GET /api/v1/planning/debts`: consulta los registros, incluidos los archivados.
- `POST /api/v1/planning/debts`: crea una deuda.
- `PUT /api/v1/planning/debts/:id`: edita sus datos.
- `PATCH /api/v1/planning/debts/:id/status`: archiva o reactiva una deuda.
- `POST /api/v1/planning/debts/simulate`: compara las estrategias sin escribir en el almacén.

El simulador recibe solo las deudas activas de la divisa solicitada. No accede a Actual Budget ni necesita movimientos, cuentas, prestamistas, servicios externos o IA. El restablecimiento local de planificación requiere confirmación explícita y elimina también los registros de deudas.

## Interpretación

Las cifras son estimaciones deterministas bajo los supuestos anteriores, no asesoramiento financiero, jurídico ni fiscal. Comprueba los saldos, APR, mínimos y condiciones de cada contrato antes de utilizar un calendario como referencia. El producto no ejecuta pagos, transferencias ni cambios de presupuesto.


## Benchmark de rendimiento

El repositorio incluye un benchmark local del motor de amortización, sin conexión a Actual Budget ni a servicios externos. Solo genera obligaciones sintéticas en EUR y ejecuta las estrategias deterministas existentes.

Ejecuta la matriz completa desde la raíz del repositorio:

```bash
npm run benchmark:debt
```

El comando construye primero `finance-core` y después informa el entorno de ejecución, tamaño de cartera, horizonte, estrategia, duración mediana, p95, rango, estado de simulación y checksum del resultado. Por defecto realiza tres repeticiones por escenario; puede ajustarse con `DEBT_BENCHMARK_REPEATS` (1–10). El modo reducido utilizado por CI se ejecuta después del build:

```bash
node scripts/debt-planner-benchmark.mjs --smoke
```

La matriz completa cubre 1, 10, 25 y 50 deudas, horizontes de 12, 120 y 600 meses, y perfiles estándar y de horizonte largo. El perfil de horizonte largo utiliza pagos mínimos sintéticos de una unidad menor para ejercitar el límite del horizonte; no representa una recomendación de pago ni una condición contractual típica.

Las mediciones sirven para comparar ejecuciones en entornos equivalentes. No hay un umbral de milisegundos en CI porque los runners y la carga del sistema varían. Cada repetición se compara con una ejecución de calentamiento mediante un checksum de la respuesta completa; una diferencia funcional hace fallar el benchmark. Las métricas se toman únicamente alrededor de la simulación, no incluyen el cálculo del checksum.


## Exportar el calendario

Después de calcular una estrategia, puedes descargar el resultado seleccionado en CSV o Excel. La exportación no vuelve a calcular ni guarda la simulación: utiliza exactamente la estrategia y el escenario visibles en pantalla.

El CSV contiene una fila por mes con la estrategia, estado, divisa, APR aplicado por deuda, saldo inicial, cargos capitalizados y su detalle, intereses, pagos mínimos, pagos adicionales, principal amortizado, pago total y saldo final. Usa BOM UTF-8, separador punto y coma y coma decimal para hojas de cálculo en español. El libro Excel incluye resumen y condiciones, calendario mensual, resultado por deuda, y supuestos y advertencias. Si se aplican cargos capitalizados, añade una hoja con el detalle.

Los importes del libro se expresan como valores numéricos en la unidad principal de la divisa y los encabezados identifican el código ISO. La exportación respeta las fracciones monetarias de divisas como JPY (0 decimales) y KWD (3 decimales). Los valores de texto se escriben como texto, nunca como fórmulas. Los archivos se generan en el navegador cuando pulsas el botón y quedan bajo el control del usuario en la carpeta de descargas; no se transmiten a servicios externos ni se incorporan al backup de la aplicación.
