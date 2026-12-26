# Exportación local de informes y movimientos

Personal Budget genera los archivos en el navegador con los datos consultados. Las exportaciones permanecen en el equipo.

## Informes

En **Informes del periodo → Exportar informe**:

- **Imprimir / Guardar como PDF** abre una vista imprimible independiente con los periodos actual y comparado, ámbito de cuentas, métricas, ingresos y gastos por categoría, tipos de cambio declarados y advertencias. En el diálogo de impresión del navegador, selecciona **Guardar como PDF**. El contenido se construye localmente. La vista carga únicamente los estilos de impresión de la propia instalación antes de abrir el diálogo; no carga fuentes, scripts ni servicios externos. Si los estilos no están disponibles, no se imprime. Si el navegador bloquea ventanas emergentes, permite la apertura para Personal Budget y vuelve a intentar la exportación.
- La casilla opcional **Incluir anexo con movimientos del periodo actual en PDF/XLSX** añade un anexo separado, con página apaisada para PDF. Se consulta el periodo actual, no el periodo comparativo; se respeta el ámbito de cuentas y se verifica el total, la unicidad de identificadores y la integridad de las páginas. Si no es posible comprobar el conjunto completo, no se produce el archivo.
- **Excel (XLSX)** crea un libro con hojas Resumen, Gastos por categoría e Ingresos por categoría, encabezados, filtros en tablas de categorías y formatos de fecha/número. Si seleccionas el anexo, se añade una hoja Movimientos con celdas de fecha, importes nativos/convertidos separados y los identificadores que permiten rastrear transferencias y desgloses.
- **CSV y JSON** mantienen los contratos de exportación existentes, conservando los valores enteros de la API local.

Los importes del resumen, las categorías y el anexo proceden del registro de Actual y del análisis consolidado, que usan dos decimales implícitos en cualquier divisa. Excel y la vista imprimible los presentan con esa misma escala, como en la pantalla de Informes; el valor original del anexo se conserva también en su columna de unidades menores. No se convierte una valoración patrimonial externa con esta regla. Los saldos de apertura identificados por Actual se excluyen de los ingresos, los gastos y el ahorro del informe; sus movimientos siguen disponibles en el anexo cuando pertenecen al periodo y al ámbito seleccionados.

## Movimientos

En **Movimientos → Preparar exportación**, la previsualización aplica el periodo, cuenta, categoría, búsqueda, filtro de movimientos sin categoría y orden que se muestran en pantalla. La exportación vuelve a consultar todas las páginas del conjunto, comprueba el total y los identificadores y no crea archivos si el resultado supera el límite o cambia durante la lectura.

- **XLSX** incluye las filas filtradas en la hoja Movimientos y una hoja Notas y criterios. Las fechas son celdas de fecha; los importes nativos y de análisis se representan con los dos decimales implícitos de Actual, como en la pantalla de Movimientos, y el valor entero original se conserva en una columna separada. Si falta una divisa válida o el entero no se puede representar con seguridad, el importe en unidades principales queda vacío; el libro cuantifica estos casos en la hoja de notas.
- **Imprimir / Guardar como PDF** crea un listado legible, con fecha, concepto, cuenta/categoría, importe nativo, importe de análisis y estado de conciliación; los importes se presentan con la misma escala que Excel. Para evitar generar documentos impracticablemente grandes, el PDF está limitado a 1.000 movimientos por exportación. Acota los filtros si se supera el límite.
- **CSV y JSON** siguen disponibles. CSV usa UTF-8 con BOM, separador punto y coma y protección frente a fórmulas; JSON mantiene identificadores, relaciones y metadatos de conversión. Ambos conservan los enteros originales de la API con dos decimales implícitos.

El límite máximo para exportar movimientos a CSV/JSON/XLSX es de 10.000 registros. No hay truncamiento silencioso: si el resultado excede el límite, no se crea ningún archivo parcial y la interfaz explica cómo reducir el conjunto.

## Divisas y seguridad

Los archivos conservan por separado el importe nativo y el importe de análisis. El importe de análisis solo se incluye cuando la API proporciona una conversión válida. La exportación no inventa tipos de cambio y no rellena importes o conversiones desconocidas con cero. En XLSX, los campos suministrados como texto siempre se serializan como celdas de texto y nunca como fórmulas; los valores numéricos legítimos permanecen numéricos.

Los filtros, periodos, ámbito de cuentas, divisa y fecha de generación se muestran en la previsualización o en el propio archivo cuando corresponda. Una exportación no es un respaldo restaurable ni sustituye al procedimiento de backup/restore de Personal Budget. Los PDF son documentos de lectura/impresión, no informes financieros certificados ni asesoramiento profesional.


## Estado portable local

La sección **Patrimonio y justificantes → Exportar estado local** genera un JSON humano versionado bajo el formato personal-budget-portable-export. El manifiesto identifica la versión de cada conjunto, procedencia, recuentos, divisa/ámbito y limitaciones.

Los conjuntos se eligen expresamente: planificación, preferencias, decisiones/alertas, revisiones periódicas, patrimonio externo, justificantes y meses concretos del presupuesto cuando esos datos están disponibles. La metadata documental se incluye por defecto al seleccionar justificantes; los binarios requieren una casilla explícita y un máximo conjunto de 20 MiB.

No se vuelve a exportar aquí el ledger de movimientos ni los informes que ya tienen CSV/JSON/XLSX propios. No se incluyen credenciales, claves, variables de entorno, logs ni rutas privadas. JSON no se trata como fórmula de hoja de cálculo; los exportadores CSV existentes siguen aplicando protección frente a inyección de fórmulas.

Este snapshot no es importable ni restaurable. No sustituye al backup cifrado unificado, que incluye los almacenes versionados y los binarios locales verificados.
