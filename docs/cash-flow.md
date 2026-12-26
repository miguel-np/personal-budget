# Saldo estimado y flujo de caja (#73)

## Propósito y límites

La vista de flujo de caja responde a «¿qué saldo podría quedar y cuándo podría caer?». No informa de un saldo bancario disponible garantizado. El adaptador obtiene el saldo de los movimientos registrados en Actual mediante su consulta oficial `getAccountBalance`, con una fecha de corte común (el mismo día UTC que utiliza la proyección). No equivale al efectivo bancario disponible ni al saldo conciliado. La interfaz calcula una estimación a partir de ese saldo contable registrado.

**Definiciones operativas:** el *saldo de cuenta* es el saldo contable devuelto por `getAccountBalance` a la fecha de corte: incluye los movimientos registrados hasta esa fecha, sin movimientos eliminados ni doble contabilización de movimientos divididos. Si no puede comprobarse, se considera desconocido; no se sustituye por el último saldo bancario sincronizado. No se asume que sea saldo conciliado ni efectivo bancario disponible. El *saldo inicial de proyección* es la suma de esos saldos de las cuentas incluidas, convertidos a la divisa elegida. El *saldo proyectado* suma al inicial los movimientos futuros registrados y compromisos confirmados; las hipótesis seleccionadas se distinguen. La *reserva* es el mínimo definido por el usuario para todo el ámbito. *Déficit potencial* significa que la estimación cae por debajo de cero, no que el banco vaya a autorizar un descubierto. La aplicación no denomina «dinero disponible para gastar» al saldo proyectado.

El saldo inicial consolidado solo se calcula cuando todas las cuentas del ámbito tienen saldo conocido y una divisa/tasa válida a la fecha de corte. Si falta cualquier dato, el saldo y todos los saldos proyectados permanecen `null`; las variaciones netas y eventos siguen visibles. Nunca se sustituye un saldo desconocido por cero.

## Horizonte, ámbito y divisa

- La consulta se ejecuta bajo demanda con horizontes de 7, 30 o 90 días, desde la fecha civil actual (incluida).
- Usa la selección global de cuentas vigente. El saldo inicial es la suma de los saldos actuales de esas cuentas después de conversión local a la divisa de análisis.
- La proyección es del ámbito elegido, no del patrimonio total. Las transferencias se muestran separadas de ingresos/gastos externos y siguen afectando al saldo. Las dos patas entre cuentas incluidas se compensan; una pata hacia/desde una cuenta excluida representa una salida/entrada del ámbito. La interfaz presenta entradas/salidas externas sin transferencias y muestra el importe bruto de traspasos en columnas propias; la variación neta de movimientos de Actual sí incluye las patas de transferencias para explicar el cambio del saldo.
- No se combinan importes de divisas distintas sin una tasa local, explícita y fechada. Las cuentas sin divisa, saldo o conversión válida se enumeran como no disponibles.
- El colchón mínimo es una reserva para el ámbito global seleccionado. Se compara con el saldo consolidado diario; no distribuye una reserva por cuenta.

## Fuentes de eventos

Cada evento conserva una procedencia diferenciada:

| Fuente | Uso en la proyección |
|---|---|
| Movimiento futuro registrado en Actual | Se incluye por su fecha e importe firmado. Si Actual proporciona `cleared`, la UI distingue confirmado, pendiente o desconocido. |
| Compromiso manual puntual activo | Se expande según fecha; requiere coincidencia de ámbito y conversión a la divisa de análisis. |
| Recurrencia confirmada | Compromiso activo mensual, trimestral o anual guardado por el usuario; se proyecta en una fuente propia. |
| Candidato recurrente estimado | Se detecta sobre hasta 800 días de historial local. Se ofrece como hipótesis separada y solo se proyecta si el usuario la selecciona expresamente. |
| Escenario hipotético | **Simular un cobro o un pago** muestra cómo cambiaría el saldo proyectado, sin guardar movimientos o compromisos ni modificar el presupuesto. |

Los movimientos divididos se normalizan por sus líneas para no sumar el padre dos veces. Los importes se mantienen en unidades menores enteras.

## Detección conservadora de duplicados

Un compromiso manual se omite del cálculo cuando coincide exactamente con un movimiento futuro de Actual en fecha, importe, dirección y etiqueta normalizada de beneficiario/título. El movimiento real permanece como fuente contada.

Si fecha, importe y dirección coinciden pero el título no permite confirmar correspondencia, ambos eventos se conservan y se presenta una advertencia. No se elimina ni se oculta el compromiso por una heurística ambigua; el usuario debe revisarlo.

## Interpretación del resultado

Si el cálculo no incluye hipótesis ni posibles duplicados, **Próximos cobros y pagos** puede mostrar hasta tres de los primeros movimientos registrados o compromisos incluidos en el periodo y en las cuentas seleccionadas para el cálculo. No es una lista completa, una confirmación bancaria ni incluye transferencias. El detalle de la proyección sigue mostrando todas las fuentes del cálculo.

- **Saldo proyectado**: saldo inicial conocido más entradas y salidas conocidas acumuladas por fecha.
- **Mínimo proyectado**: menor saldo diario dentro del horizonte.
- **Déficit potencial**: primera fecha en que el saldo estimado sería negativo.
- **Incumplimiento de reserva**: primera fecha por debajo del colchón configurado.
- **Variación neta**: suma de todos los movimientos del ámbito, incluidas transferencias; puede calcularse aunque el saldo inicial sea desconocido.
- **Entradas/salidas externas**: excluyen las patas de transferencias internas, que se presentan en totales separados.

Los resultados son escenarios estimados. No anticipan movimientos no registrados, descubiertos, intereses, liquidaciones ni cambios futuros de tipo de cambio.

## API

`POST /api/v1/cash-flow/project`

Cuerpo estricto: `horizonDays` (7/30/90), `reserveMinor` opcional, `scenario` opcional con fecha/importe/dirección/descripción y `recurringCandidateIds` opcional. Los candidatos se detectan sobre hasta 800 días de historial en divisa nativa y se separan por beneficiario, cuenta, categoría y moneda. Solo los seleccionados se incluyen en la proyección: cada importe se convierte individualmente a la divisa de análisis con una tasa local válida a fecha de corte; si falta conversión, el candidato sigue visible pero no genera eventos proyectados. Todas las hipótesis se etiquetan como tales. La respuesta incluye corte, horizonte, divisa, ámbito, saldos desconocidos, eventos reales, compromisos puntuales, recurrencias confirmadas, candidatos y eventos recurrentes estimados.

## Privacidad

El cálculo es local y determinista. No usa Ollama y no escribe en Actual.
