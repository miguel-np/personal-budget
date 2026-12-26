# Patrimonio externo, justificantes y portabilidad

## Límites de autoridad y procedencia

Actual Budget sigue siendo la fuente de verdad para cuentas, movimientos y presupuestos. Personal Budget añade tres conjuntos locales separados:

- **Clasificación patrimonial de cuentas Actual:** solo etiqueta una cuenta existente como activo o pasivo; no cambia su saldo ni la cuenta en Actual.
- **Activos y pasivos externos:** inmuebles, vehículos, carteras, efectivo externo, préstamos, hipotecas y otros elementos que no aparecen como cuenta de Actual.
- **Justificantes:** binarios privados y metadata local que pueden vincularse a un movimiento existente, sin modificarlo.

Una valoración manual no es un movimiento ni una operación de inversión. El sistema no infiere rentabilidad, rendimiento fiscal, valor de mercado ni disponibilidad de efectivo. Cada cifra conserva fecha, divisa y procedencia. Las valoraciones se añaden como snapshots: no hay una operación que permita editar o borrar un snapshot aislado. Para corregirlo, añade una valoración posterior o elimina explícitamente el elemento completo y su historial.

## Contrato de persistencia patrimonial

El archivo wealth-data.json usa version: 1 e incluye:

- Configuración explícita: antigüedad máxima de valoración (30–365 días, 90 por defecto) e inclusión o no de cuentas fuera de presupuesto.
- Clasificación asset/liability por ID de cuenta Actual. No se deduce a partir del nombre o signo del saldo.
- Elementos externos con UUID, tipo, nombre, propietario/notas, divisa, estado activo/archivado y referencia opcional a una cuenta Actual duplicada.
- Historial de snapshots con UUID, fecha civil, importe en unidades monetarias menores de la divisa del elemento (por ejemplo, yenes enteros para JPY o milésimas para KWD), divisa, fuente y notas. Cuando se facilita cantidad y precio unitario, el importe se calcula de forma determinista con aritmética entera y redondeo half-up a unidades menores.

El archivo se valida con Zod, límites de tamaño y cardinalidad, IDs únicos, clasificación de tipos, importes enteros seguros y coincidencia entre divisa del elemento y de cada snapshot. Las escrituras usan fichero temporal, permisos 0700/0600, rename y un lock serializado por directorio dentro del proceso API.

Un elemento vinculado a una cuenta de Actual queda excluido automáticamente del patrimonio externo. No se permite que el mismo ID de cuenta aparezca vinculado a más de un elemento local. Este vínculo es una referencia para evitar doble cómputo; no crea ni reconcilia cuentas.

## Contrato del patrimonio consolidado

GET /api/v1/wealth/summary consolida los saldos de las cuentas Actual incluidas en el ámbito global con el último snapshot elegible de cada elemento externo:

- Las cuentas Actual requieren clasificación explícita, saldo conocido y conversión válida. Si Actual no proporciona una divisa nativa válida, se utiliza la divisa manual configurada para esa cuenta; una divisa nativa válida de Actual tiene precedencia.
- La conversión usa solo los tipos de cambio locales cuya fecha efectiva sea igual o anterior a la fecha del saldo/valoración. No se consultan tipos de cambio ni precios externos.
- Los campos monetarios del consolidado conservan dos decimales implícitos en la divisa de análisis, como los saldos de Actual. Cada valoración externa se ajusta desde la precisión de su divisa y se redondea una vez, después de aplicar el cambio. Si la divisa no se reconoce o el importe convertido supera el rango seguro, la valoración no se suma y se advierte que la cobertura es incompleta.
- Cada valoración tiene una fecha de vigencia. Si falta, está fuera del periodo configurable o no tiene conversión fechada, el patrimonio neto consolidado se marca incomplete y netWorthMinor pasa a null; no se presenta un total parcial como si fuera completo.
- El subtotal neto de Actual también pasa a null si alguna cuenta incluida carece de clasificación, saldo o conversión; un subtotal parcial no se presenta como patrimonio de Actual. Si la cobertura de Actual es completa pero la externa no, el subtotal completo de Actual sigue disponible.
- Activos y pasivos se muestran por separado. El patrimonio neto descuenta pasivos con signo. El efectivo externo solo suma las valoraciones recientes que se pudieron convertir. Con cobertura incompleta, ese subtotal no acredita el saldo total ni que sea cero; tampoco se interpreta como saldo presupuestario ni como dinero automáticamente disponible.
- Elementos archivados, duplicados por Actual o excluidos expresamente no contribuyen al total y se identifican en la cobertura.

No se debe confundir el patrimonio neto con el saldo de caja, la liquidez disponible, el valor de compra o la rentabilidad. Si falla únicamente la consulta del patrimonio consolidado, puedes reintentar el cálculo sin volver a cargar el inventario o los justificantes. Un error de consulta no equivale a una cobertura incompleta ni a un valor cero.

## Contrato de justificantes

El archivo documents-index.json usa version: 1. Los binarios viven fuera del directorio público de Vite, en `APP_STATE_DIR/budgets/<clave-opaca>/documents/`. Cada nombre se genera en servidor como UUID.pdf, UUID.jpg o UUID.png; el nombre original no forma parte de la ruta.

- Tamaño máximo por archivo: 10 MiB; máximo de 2.000 documentos y 100 vínculos por documento.
- Se admiten solo firmas PDF, JPEG y PNG; no se confía en el nombre ni en el MIME enviado por el navegador.
- El fichero usa permisos privados 0600 y el directorio 0700. La metadata conserva tamaño, SHA-256, tipo detectado, fecha, emisor, importe/divisa opcionales, clasificación, tags, notas y estado de revisión.
- Los estados pending, reviewed e incomplete son decisiones manuales. No hay OCR, extracción fiscal automática ni envío remoto a IA.
- Para vincular un justificante, elige una cuenta abierta incluida en el análisis, el mes y, si te ayuda, el concepto. La búsqueda local muestra hasta 20 resultados por consulta; selecciona el movimiento y pulsa Guardar vínculo. No se guarda nada al buscar o seleccionar. Los movimientos de otra cuenta abierta o el registro original de un desglose se pueden indicar mediante Opciones avanzadas si conoces su identificador, cuenta y fecha.
- Los vínculos guardan ID de movimiento, cuenta y fecha. Antes de guardarlos, el servidor vuelve a leer el movimiento en Actual y exige que coincidan los tres campos. No escribe ni altera el movimiento.
- Si el presupuesto cambia en otra pestaña, la búsqueda o el guardado del vínculo se bloquean hasta recargar la aplicación. Si solo cambió la lista de vínculos, pulsa Actualizar vínculos, revisa la lista actual y vuelve a elegir el movimiento. No se repite el guardado automáticamente.
- Archivar conserva archivo, metadata y vínculos. El borrado exige confirmación y elimina el índice y el binario; no equivale a archivar. La eliminación no es una función de retención automática.

El inventario de backup valida que no existan binarios huérfanos, rutas no generadas, enlaces simbólicos, tamaños distintos o hashes/firmas inconsistentes. Un índice o carpeta incoherentes provocan que el backup falle en lugar de omitir evidencia.

## API y portabilidad

- GET/POST/PATCH/DELETE /api/v1/wealth/assets gestiona elementos externos.
- POST /api/v1/wealth/assets/:id/valuations añade un snapshot inmutable.
- PATCH /api/v1/wealth/assets/:id/status archiva/reactiva; DELETE exige confirmación.
- PUT /api/v1/wealth/accounts/:accountId/classification guarda clasificación Actual explícita.
- GET/POST/PATCH /api/v1/documents, PUT /api/v1/documents/:id/links, descarga, archivado y borrado gestionan la custodia local.
- GET /api/v1/documents devuelve `linkContext`, una referencia local y efímera al presupuesto activo. Un cliente puede verificar esa referencia mediante `expectedLinkContext` en GET /api/v1/transactions. Para guardar vínculos de forma condicional, PUT /api/v1/documents/:id/links acepta `{expectedLinkContext, expectedLinks, links}`: si cambió el presupuesto o la lista de vínculos durante la revisión, responde con 409 y no reemplaza la lista. Debe revisarse de nuevo antes de reintentar. El formato anterior de lista simple sigue disponible por compatibilidad y no incluye estas comprobaciones de contexto y concurrencia.
- GET /api/v1/portable-export requiere conjuntos de datos explícitos. El JSON lleva formato/versión, fecha, contexto de divisa/ámbito, manifiesto por conjunto, procedencia, recuentos, limitaciones y exclusiones. Incluye planificación, preferencias, alertas/decisiones, revisiones, patrimonio y documentos; también puede exportar meses concretos de presupuestos accesibles en Actual.
- Los binarios documentales solo se incluyen si se solicitan expresamente y el total no supera 20 MiB. En otro caso se exportan únicamente metadata y vínculos.
- Movimientos e informes no se duplican en este JSON; siguen disponibles en sus exportadores CSV/JSON/XLSX existentes. Los CSV existentes protegen las celdas de texto frente a fórmulas.

La exportación portable es una instantánea humana, no importable ni restaurable. No contiene secretos, claves, contraseñas, logs, rutas privadas o configuración del entorno. La recuperación integral se hace con el backup cifrado unificado.

## Backup y compatibilidad

El backup actual (esquema v4) incluye `wealth-data.json`, `documents-index.json` y los binarios validados de cada partición. El manifiesto registra la identidad de la imagen endurecida aprobada, su plataforma y el tamaño y SHA-256 de los ficheros de estado y documentos inventariados de Personal Budget. La recuperación completa solo se admite para una copia v4 con la misma identidad y plataforma aprobadas.

La recuperación selectiva del estado de un presupuesto admite copias v3 o v4 autenticadas, con la clave original y una partición de destino de identidad coincidente. No recupera los movimientos de Actual. Las copias anteriores deben conservarse; no se restauran ni migran mediante runtimes antiguos. Consulta [Copias y restauración](backup-restore.md) para el procedimiento y sus límites.
