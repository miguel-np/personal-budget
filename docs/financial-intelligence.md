# Centro de inteligencia financiera

El centro de inteligencia reúne hallazgos deterministas en una bandeja revisable. El contrato versionado schemaVersion 1 se valida en la API. Cada hallazgo incluye una identidad estable, huella de evidencias, regla que lo activa, periodo, ámbito de cuentas, divisa, métricas agregadas, limitaciones, prioridad explicada y estado de revisión.

## Reglas de la primera versión

- **Cambios de gasto e ingresos:** compara ventanas contiguas de la misma duración. Requiere al menos tres movimientos comparables en cada ventana, divisa coincidente y cero movimientos sin conversión válida. Se activa con una diferencia absoluta de al menos 5.000 unidades menores y una variación relativa de al menos el 20 %. Identifica aumentos o reducciones; no atribuye causas.
- **Persistencia:** para ventanas de hasta 92 días consulta una tercera ventana equivalente. La prioridad sube una categoría cuando la misma dirección vuelve a superar ambos umbrales. Si falta historial suficiente, la persistencia figura como no evaluada, nunca como ausencia de persistencia.
- **Movimientos sin categoría:** muestra el número y los importes agregados de movimientos normalizados sin categoría. Excluye transferencias internas; la normalización de movimientos divididos evita contar el padre y sus líneas hijas como movimientos separados. Nunca asigna categorías.
- **Desviaciones presupuestarias:** exige presupuesto y gasto conocidos en Actual Budget, análisis del mes completo, todas las cuentas y coincidencia entre la divisa presupuestaria y la de análisis. Así evita atribuir un presupuesto global a una selección parcial de cuentas.
- **Compromisos próximos:** muestra compromisos activos registrados localmente, dentro de los 30 días siguientes y compatibles con la divisa y el ámbito de cuentas actuales. Son datos de planificación, no confirmaciones bancarias.
- **Posibles pagos recurrentes:** aplica el detector existente sobre hasta 12 meses de historial y muestra candidatos cuya próxima fecha estimada cae en los siguientes 30 días. No afirma que se trate de una suscripción ni garantiza el siguiente cargo.
- **Progreso de objetivos:** cada objetivo activo compatible con el ámbito y la divisa genera una proyección determinista. Se marca como progreso cuando la aportación configurada alcanza la meta y como riesgo cuando no llega a tiempo; se diferencia la aportación planeada del flujo máximo potencial.

Las prioridades consideran impacto, persistencia cuando se puede medir y proximidad temporal. Las reglas y umbrales se incluyen en la evidencia. Prioridad no significa certeza. La primera versión no modela estacionalidad, inflación, eventos excepcionales ni cambios estructurales.

## Periodo y filtros

La interfaz permite cambiar explícitamente las fechas desde/hasta para analizar una ventana, además de filtrar por tipo y estado de revisión. Cambiar las fechas recalcula el intervalo elegido y no altera el periodo predeterminado del resto del dashboard.

La API pagina los hallazgos con `offset` y `limit` (máximo 100) y admite `reviewStatus` y `findingType`; los filtros se aplican antes de paginar. El centro permite recorrer todas las páginas y conserva las acciones de revisión para hallazgos fuera de la primera. La revisión periódica sigue limitada a 100 y avisa cuando hay más; el resto se consulta en el centro.

## Identidad y revisión

El ID permanece estable para la misma regla, sujeto, periodo y ámbito. La huella cambia si cambian materialmente las métricas o las evidencias; una decisión anterior no oculta evidencia nueva. Los hallazgos se deduplican por ID.

Los estados son pendiente, útil confirmado (estado interno reviewed), descartado y aplazado. La opción «Marcar útil» registra una señal positiva explícita del usuario. Los aplazamientos expiran y la API los limita a 90 días; la interfaz permite aplazar durante siete días. Las revisiones se validan y escriben atómicamente en financial-intelligence-state.json, bajo el directorio local de datos de la API, con permisos restrictivos y límites de tamaño. El archivo conserva solo ID, huella y metadatos de revisión, no importes ni detalles de movimientos.

El backup cifrado unificado incluye `financial-intelligence-state.json` en la whitelist de estado propio de Personal Budget. Se conserva solo la identidad/huella y los metadatos de revisión; no se duplican importes ni filas de movimientos. La copia permanece local y debe protegerse junto con la clave separada de cifrado.

## Métricas de utilidad sin telemetría

El panel calcula en local el número de hallazgos marcados útiles/descartados y la tasa de descarte entre hallazgos con feedback explícito. Esta tasa es una señal de utilidad declarada, no la precisión ni la tasa de falsos positivos del detector. El núcleo también expone un evaluador para calcular verdaderos positivos, falsos positivos, falsos negativos, precisión y tasa de falsos positivos sobre un conjunto sintético o curado con etiquetas independientes; si falta denominador, la métrica queda como no disponible. Las pruebas usan fixtures sintéticos. No se transmiten estas métricas ni el feedback a servicios externos.

## IA local opcional y privacidad

La lista funciona sin Ollama. Solo cuando la persona pulsa «Explicar con IA local», la API puede enviar al modelo local configurado una síntesis agregada del periodo, tipo de hallazgo, explicación determinista, reglas y limitaciones. No se envían filas de movimientos, notas, nombres de cuentas ni títulos de objetivos o compromisos. La IA no modifica el hallazgo ni sus métricas. Si Ollama está desactivado o no disponible, el análisis determinista continúa; no se utiliza IA remota ni telemetría para este flujo.

## Validación

Las pruebas unitarias cubren comparaciones, periodos equivalentes, datos escasos, divisas incompatibles, conversiones pendientes, persistencia, identidad y movimientos sin categoría. Las pruebas de API cubren el contrato versionado, la revisión y el modo de IA desactivada. Las pruebas E2E cubren evidencia y revisión desde la interfaz, además de los estados vacíos y de error.

Para validar el repositorio completo:

    npm run typecheck
    npm run lint
    npm test
    npm run build
    npm run test:e2e

El centro es informativo: no detecta fraude, no ofrece asesoramiento fiscal, de inversión o crédito y no aplica cambios automáticos al presupuesto.


## Detección y revisión de anomalías financieras (issues #69 y #223)

La detección se integra con el centro mediante el tipo versionado \`financial-anomaly\`. El motor en \`packages/finance-core/src/anomalies.ts\` es determinista, usa datos locales y no depende de la IA. Cada candidato incluye subtipo, periodo, ámbito, divisa, observaciones, mediana, diferencia absoluta y relativa, umbral aplicado y limitaciones.

### Reglas v1

- **Ventanas:** selección de 3, 6, 12 o 24 periodos históricos de igual duración. Se consultan como máximo los 730 días anteriores para acotar el coste; la API lo indica cuando el horizonte pedido excede ese límite.
- **Umbrales configurables:** el usuario elige un mínimo absoluto (2.500, 5.000, 10.000 o 25.000 unidades menores de la divisa activa) y un porcentaje (20, 30, 50 o 75 %). Para agregados y operaciones individuales el umbral efectivo es el máximo entre mínimo absoluto, cambio relativo y tres desviaciones absolutas medianas escaladas (\`3 × 1,4826 × MAD\`).
- **Gasto total, categoría y beneficiario:** comparación con medianas de ventanas equivalentes. Los beneficiarios se normalizan por acentos, mayúsculas, puntuación y espacios, pero no se emplean similitudes difusas.
- **Ingresos y reembolsos:** se agregan aparte según categoría y signo. Los movimientos positivos sin categoría no se suponen ingresos; los reembolsos no se incorporan a ingresos clasificados ni se tratan como gasto negativo.
- **Frecuencia:** cuenta grupos de movimientos únicos; las líneas de un split comparten identidad de grupo.
- **Duplicados candidatos:** igualdad exacta de cuenta, fecha, importe firmado, beneficiario normalizado y divisa. La regla es deliberadamente precisa, no demuestra duplicidad y no elimina, fusiona ni modifica operaciones.
- **Comercios nuevos:** un gasto ya importado o sincronizado se señala cuando no aparece el mismo beneficiario normalizado en la ventana histórica comparable. La ausencia de coincidencias no significa que la persona desconozca el comercio ni que exista fraude.
- **Cargos pequeños repetidos:** agrupa por beneficiario normalizado al menos tres gastos del periodo de hasta 1.000 unidades menores cada uno. Muestra el total acumulado y las operaciones origen; transferencias, reembolsos, ingresos, líneas divididas y divisas no comparables quedan fuera.
- **Importes individuales atípicos:** compara cada operación con hasta 24 gastos/ingresos previos del mismo beneficiario normalizado y tipo de flujo. Requiere historial suficiente; un cambio pequeño o una referencia incompleta se abstiene de alertar.
- **Estacionalidad:** para un mes natural completo y al menos 12 ventanas, se comparan meses homólogos de años previos si hay dos o más observaciones completas disponibles. Si no se puede ajustar, la evidencia lo declara.
- **Ámbito y divisa:** se usan las cuentas incluidas en la preferencia global activa. Movimientos sin conversión válida se excluyen; si la cobertura no es completa, se omiten de forma conservadora las comparaciones agregadas.
- **Historial insuficiente:** las reglas estadísticas se abstienen hasta contar con el mínimo de observaciones necesarias.

Los umbrales y tipos de alerta se envían al recalcular, revisar o solicitar explicación, para que la misma configuración regenere la identidad y huella correspondientes. Los candidatos incluyen referencias a las operaciones exactas (fecha, importe, beneficiario, categoría y cuenta) para que el detalle abra esos movimientos, no una lista genérica. Se conservan solo en la respuesta calculada; el almacén local de revisiones no guarda importes ni detalles financieros.

La clasificación local de un comercio nuevo ofrece **reconocido**, **no reconocido** y **pendiente**. Se puede deshacer y rehacer; el historial completo permanece visible e indica qué revisión está activa y cuáles están por rehacer. Una nueva decisión después de deshacer descarta únicamente la rama de rehacer. Esta clasificación es independiente del estado de revisión del hallazgo y nunca modifica ni elimina movimientos.

Los cargos pequeños repetidos se detectan con una regla v1 explícita de al menos tres cargos de hasta 1.000 unidades menores por beneficiario normalizado en el periodo elegido. El importe acumulado y cada operación son evidencia revisable; el patrón puede ser legítimo y no se presenta como fraude confirmado. La aplicación no recibe autorizaciones en tiempo real ni contacta con el banco. No se envían movimientos a servicios externos: la explicación opcional solo se solicita mediante acción explícita y usa el modelo local configurado.

### Validación de calidad

Las pruebas sintéticas cubren cambios puntuales, variación normal, historial corto, normalización de beneficiarios, nombres similares, reembolsos, monedas no comparables, transferencias, splits, duplicados legítimos que son falsos positivos y estacionalidad. \`evaluateFindingQuality\` calcula precisión y tasa de falsos positivos a partir de etiquetas independientes; esos valores describen solo el conjunto etiquetado usado y no se presentan como calidad medida en datos reales. No hay telemetría externa.


La revisión contempla cuatro decisiones: **útil**, **esperado**, **descartado** y **aplazado** (7 días desde el panel). «Esperado» es distinto de descartar y permanece aplicado mientras la huella de evidencia siga igual. Si la evidencia cambia materialmente, el estado efectivo vuelve a «pendiente». El almacén persiste solo ID, huella, estado y fecha de actualización; no conserva importes ni filas de movimientos.
