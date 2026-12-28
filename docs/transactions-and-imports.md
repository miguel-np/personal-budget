# Movimientos e importaciones bancarias

## Formatos admitidos

Personal Budget admite CSV, OFX, QFX compatible y dos perfiles manuales de una sola cuenta en UTF-8. QIF y CAMT.053 se convierten en el navegador a una tabla para revisión con el flujo CSV. No están disponibles en la bandeja vigilada.

- **QIF** admite Bank, Cash o CCard, año de cuatro cifras e importes con punto decimal. Comprueba el orden de día y mes. El concepto combina beneficiario y nota. No se trasladan categorías, números de cheque ni marcas de conciliación. Se rechazan desgloses y traspasos explícitos.
- **CAMT.053** admite XML con un único extracto, divisa de cuenta coincidente, fecha contable sin hora, apuntes BOOK sin agrupaciones múltiples y concepto de remesa o información adicional. Se rechazan otras divisas, apuntes pendientes y estructuras incompatibles. Revisa los signos y la cuenta de destino antes de confirmar.

## Flujo recomendado

1. Entra en la web oficial de tu banco.
2. Exporta el periodo de movimientos que quieras importar. No entregues tu contraseña bancaria a `personal-budget`.
3. En Personal Budget, abre **Cuentas**. Si la cuenta todavía no existe, pulsa **Crear cuenta**, revisa el saldo inicial inmediatamente anterior al extracto y su fecha, y confirma. Si usas un ámbito de cuentas seleccionado, incluye esa cuenta antes de importar. Abre **Movimientos → Importar un extracto** y elige la cuenta destino. Si el formato no es compatible, exporta CSV u OFX desde el banco; no cambies la extensión del archivo.
4. Para CSV, revisa el mapeo de columnas, el formato de fecha, el separador decimal y el signo del importe en la vista previa.
5. Comprueba que ingresos y gastos no hayan quedado invertidos.
6. Revisa duplicados y compara el saldo final con el banco.
7. Clasifica las operaciones que sigan sin categoría.

No existe garantía de compatibilidad universal con todos los formatos propietarios. En algunos casos tendrás que elegir otra exportación disponible en tu banco, como CSV, y revisar el mapeo.

## Reglas para evitar errores

- Haz una copia de seguridad antes de una importación masiva.
- Empieza con un periodo pequeño y contrasta varios movimientos.
- No abras ni ejecutes macros de archivos bancarios; usa exportaciones del banco y herramientas de confianza.
- No guardes extractos en el repositorio Git.
- Comprueba si el fichero contiene cargos y abonos en columnas separadas.
- Evita importar dos veces el mismo periodo. Actual intenta detectar duplicados, pero la detección no es infalible.
- Tras importaciones grandes, compara los saldos por cuenta y revisa un conjunto representativo de transacciones.

## Importación de datos en `personal-budget`

El flujo propio admite CSV, OFX y QFX compatibles con un perfil OFX bancario o de tarjeta estricto. El perfil OFX no admite QFX propietario. En la selección manual, los ficheros se leen y analizan en el navegador. El contenido original no se envía al API: únicamente se transmiten los registros normalizados cuando se solicita una previsualización o una confirmación local. Actual Budget sigue siendo la única fuente de verdad y la conciliación se realiza mediante `@actual-app/api`; no se modifican archivos internos, SQLite ni ficheros de sincronización.

Puedes crear la cuenta destino sin salir de Personal Budget. Si no había saldo previo, escribe 0; no se registra un movimiento de apertura para saldo cero. No se importan filas al crear la cuenta. Si no se puede verificar el resultado o su divisa, comprueba el listado y el saldo antes de continuar; no repitas automáticamente la creación. La cuenta nueva utiliza la divisa del presupuesto local.

Antes de confirmar, comprueba el intervalo de las filas preparadas en **Comprueba el extracto**. Si un OFX o QFX compatible declara una divisa reconocida y no indica otras divisas, también se muestran cargos, abonos y el neto de las filas. Los importes incluyen las coincidencias que Actual pueda omitir o actualizar; no representan el saldo de la cuenta. El CSV y los OFX sin una divisa verificable muestran fechas, no sumas.

### Bandeja de extractos en Linux

La bandeja vigila únicamente carpetas explícitamente configuradas en el equipo que ejecuta la API. Añade a `.env` una lista JSON de rutas absolutas, por ejemplo `STATEMENT_INBOX_FOLDERS='["/home/usuario/Extractos"]'`, y reinicia la aplicación. Se admiten hasta diez carpetas. En otros sistemas la vigilancia no está disponible; la selección manual continúa funcionando.

En Movimientos, abre **Importar un extracto**, activa la carpeta y explórala. La API lee los archivos autorizados y los envía al navegador para analizarlos con los mismos parsers que la selección manual. No se piden credenciales bancarias ni se envían extractos a IA. Selecciona la cuenta destino, revisa las filas y advertencias, previsualiza y confirma expresamente la escritura. Activar o explorar una carpeta no importa movimientos.

Cada exploración admite como máximo 2.000 entradas de directorio, 200 extractos y 20 MB en total; cada fichero conserva el límite de 350.000 bytes. Solo se examinan archivos CSV, OFX o QFX del directorio configurado, sin recorrer subdirectorios ni seguir enlaces de archivo. Si se alcanza un límite o falla la exploración, reduce el contenido de la carpeta o corrige el problema indicado antes de volver a explorar.

Pausar o revocar detiene la vigilancia y el acceso de la bandeja. Al reiniciar o restaurar, las carpetas vuelven a quedar pausadas y hay que activarlas de nuevo. La copia cifrada conserva metadatos de la bandeja, no los extractos originales; tras restaurar, las entradas no importadas requieren revisión antes de confirmar. Si el resultado es parcial o incierto, revisa los movimientos en Personal Budget, vuelve a previsualizar y confirma la revisión manual antes de otro envío.

Para evitar eludir esa revisión al seleccionar el mismo archivo manualmente, la API conserva huellas locales con clave de los identificadores y datos mínimos de las operaciones enviadas. Bloquea una confirmación manual que coincida con una escritura de bandeja pendiente y pide resolverla desde la bandeja. Si se restaura un estado antiguo sin esas huellas, bloquea conservadoramente las confirmaciones manuales mientras exista una revisión incierta. Las coincidencias no prueban duplicidad; pueden requerir una revisión manual aunque sean legítimas.

### CSV

- El CSV debe ser UTF-8 válido. Se rechazan UTF-16/UTF-32 y bytes inválidos; no se hace conversión silenciosa.
- Límites: 350.000 bytes, 2.000 filas de datos, 64 columnas y 2.000 caracteres por celda. Las comillas malformadas, contenido después del cierre de comillas, campos fuera de límite y filas con distinto número de columnas se rechazan.
- El usuario asigna fecha, concepto, importe firmado o columnas de cargo/abono y, opcionalmente, categoría e identificador bancario estable (por ejemplo, FITID o ID de operación). Si falta una categoría, puedes crearla desde **Presupuestos → Catálogo de categorías** antes de seleccionar el archivo. Si ya lo habías seleccionado, elige el archivo de nuevo al regresar a Movimientos.
- La identidad nueva se deriva mediante SHA-256 de la cuenta destino y de un identificador de origen normalizado cuando se proporciona. Si no existe, se deriva de fecha, importe en unidades menores y concepto normalizado. El valor bruto del identificador bancario no se incorpora al identificador importado.
- Un mismo identificador de origen con datos incompatibles se rechaza; no se selecciona una de sus versiones silenciosamente. Las filas inválidas se aíslan con diagnósticos que solo indican número de fila y tipo de error. La aplicación exige confirmar expresamente que se importarán solo las filas válidas.
- Las filas exactas repetidas se agrupan antes de la previsualización. El usuario debe decidir entre omitir copias o conservar cada repetición como operación independiente. La primera copia conserva el mismo ID aunque cambie la cantidad de repeticiones del archivo; las copias adicionales llevan sufijos de ocurrencia.
- Sin identificador bancario no existe deduplicación universal infalible: dos operaciones legítimas pueden coincidir en fecha, importe y concepto. La aplicación no borra duplicados ambiguos automáticamente.

**Compatibilidad de CSV históricos:** versiones anteriores derivaban `imported_id` del número de fila, contenido y categoría. Esos IDs ya guardados no se migran automáticamente y no coincidirán necesariamente con los nuevos IDs. El algoritmo actual no incorpora el número de fila ni la categoría; aun así, no puede reconstruir el ID histórico ni garantizar que Actual concilie automáticamente esos registros. Antes de volver a importar un periodo procesado con una versión anterior, consulta el historial de Movimientos del presupuesto en Personal Budget y realiza una comparación manual respaldada.

### OFX y QFX compatible

La importación OFX propia está limitada a SGML 1.02/1.03 y XML OFX 2.x. El QFX compatible usa la misma normalización e identidad FITID solo si contiene un único extracto bancario o de tarjeta, cuenta de origen identificada, CURDEF reconocido y ninguna extensión propietaria o estructura no admitida. Consulta la [guía de importación OFX](ofx-import.md) para el detalle del perfil soportado, codificaciones y tratamiento de registros rechazados o repetidos.

### Confirmación, resultados parciales y recuperación

- La previsualización usa `dryRun: true`; cancelar antes de confirmar no escribe movimientos. La confirmación requiere una acción explícita.
- Actual recibe `reimportDeleted: false`; los movimientos previamente eliminados no se reimportan automáticamente.
- Para registros con `imported_id`, el adaptador consulta la cuenta destino y esos identificadores mediante AQL oficial de Actual en lotes acotados. Si AQL no está disponible, la consulta excede el límite de seguridad o hay varias coincidencias para un mismo ID, la importación se bloquea sin escribir. No se usa un fallback por fechas que pudiera pasar por alto una operación cuya fecha cambió.
- Si el ID ya existe y el contenido importado coincide, la operación es un no-op. Si cambian campos importables, se actualiza la transacción existente por su ID de Actual, se sincroniza y se verifica su lectura antes de informar el resultado. Los campos que no forman parte del extracto no se sobrescriben.
- La API local conserva los conteos de añadidos, actualizados y errores que Actual devuelve, pero nunca expone los detalles internos del proveedor.
- Si Actual informa de errores parciales o se pierde una respuesta después de enviar la confirmación, el resultado se considera parcial o incierto. La interfaz bloquea un segundo envío directo y no reintenta escrituras automáticamente.
- Si sigues revisando el envío en el mismo formulario, pulsa **Consultar movimientos** para ver las filas de la cuenta y el intervalo originales. La consulta puede incluir otros movimientos y desgloses; no certifica qué filas se guardaron ni descarta que existan otras fuera de la página o del periodo. Si no se conoce el intervalo original o supera cinco años, revisa manualmente el historial de Movimientos. Ejecuta una nueva previsualización de solo lectura y confirma manualmente que has revisado el resultado antes de autorizar otro envío. Este control reduce reintentos a ciegas; no convierte la importación en una transacción distribuida ni permite deshacer automáticamente las escrituras ya aceptadas.


### Recuperar una confirmación manual tras reiniciar

Vuelve a seleccionar el extracto en la misma cuenta y presupuesto. Si coincide el conjunto de identificadores importados de un envío pendiente, la API exige una nueva previsualización y una confirmación explícita de la revisión. El aviso funciona también después de reiniciar la API o desde otro navegador conectado a la misma instalación. La autorización dura cinco minutos, es de un solo uso y solo vale para los registros y el contexto de la nueva previsualización.

El estado del presupuesto conserva una huella con clave de los identificadores y la cuenta, además de un identificador aleatorio del intento. El navegador mantiene un aviso complementario cuando la API completó el envío pero se perdió la respuesta. Si cambias la cuenta o seleccionas un conjunto distinto de filas, comprueba los movimientos antes de reenviar. El aviso indica que debes revisar el historial y no determina qué filas se guardaron.

## Exportación local de movimientos e informes

En Movimientos, aplica el periodo y los filtros deseados y pulsa Preparar exportación. La previsualización muestra periodo, ámbito de cuentas guardado, cuenta/categoría, búsqueda, filtro de movimientos sin categoría y número exacto de registros. La descarga requiere una segunda acción explícita. Se consultan todas las páginas filtradas, no solo la página visible; por seguridad la interfaz limita cada exportación a 10.000 movimientos.

- CSV: UTF-8 con BOM, separador punto y coma, comillas dobles escapadas, registros CRLF y fechas ISO AAAA-MM-DD. Los importes se representan como enteros en unidades menores (importe_minor), con divisa nativa y, si existe, importe/divisa de análisis y metadatos de conversión. Las columnas de texto neutralizan prefijos que algunas hojas de cálculo interpretarían como fórmulas.
- JSON: incluye esquema/versionado, filtros, marca temporal, IDs de movimiento/cuenta/categoría, vínculos de transferencia y desglose disponibles, importes nativos/de análisis y metadatos de conversión devueltos por la API.
- Informes: CSV y JSON documentan periodo actual/comparado, ámbito de cuentas, divisa de análisis, tasas utilizadas y advertencias. Si las divisas de los periodos no coinciden, se omiten las variaciones monetarias. Los importes agregados se exportan como valores calculados por la API, en unidades menores, sin volver a calcularlos en el navegador.
- Si no hay resultados o la API devuelve una consulta incompleta, no se genera ningún archivo engañoso. La exportación es de solo lectura y sucede en el navegador; no sube archivos, no usa telemetría y no sustituye un backup completo de Actual Budget. No incluye necesariamente preferencias, configuración, historial ni datos privados que la API no exponga.

## Datos que no deben compartirse
Los CSV, OFX, QFX, QIF, CAMT y las bases de datos de presupuestos pueden revelar hábitos, ingresos, comercios, ubicaciones y obligaciones financieras. Trátalos como datos altamente sensibles. No los adjuntes a issues, commits ni conversaciones de soporte.


## Rendimiento y límites de historiales

GET /api/v1/transactions filtra por cuenta y fechas en el límite del repositorio, y conserva el contrato paginado por limit/offset. La API oficial de @actual-app/api usa getTransactions(accountId, startDate, endDate) y no expone limit, offset ni cursor. No se debe presentar la paginación actual como paginación ejecutada por la base de datos de Actual ni leer/escribir su base de datos por vías no oficiales.

La API procesa como máximo **100.000 movimientos presentados por petición** (los hijos de splits cuentan como filas presentadas). Una consulta que exceda el límite devuelve HTTP 422 con TRANSACTION_QUERY_TOO_BROAD; reduce el intervalo de fechas o selecciona una cuenta. La respuesta mantiene el total exacto dentro de ese presupuesto. Para reducir memoria adicional, los movimientos se procesan cuenta por cuenta y una selección de tamaño offset + limit conserva los candidatos que corresponden a la página, en lugar de materializar listas intermedias completas y ordenar todos los resultados. El orden incorpora un desempate determinista por ID.

El endpoint consulta el periodo solicitado en **ventanas secuenciales por mes natural** y deja de pedir meses posteriores cuando agota el presupuesto de 100.000 movimientos presentados. Esto evita materializar a la vez el resultado de todo un periodo de varios años, sin alterar el orden global, los filtros o la semántica de los splits. El SDK sigue materializando las filas de cada mes individual: un solo mes excepcionalmente denso aún puede causar un pico de memoria elevado, y esta estrategia no equivale a paginación por cursor dentro de Actual. No se introduce una caché ni una base financiera paralela sin evidencia de perfilado.

**Evaluación histórica de ActualQL en el SDK** (verificada contra `@actual-app/api` 26.10.0, no una versión de servidor admitida): la API oficial también expone `aqlQuery`/`q`, que admite `filter`, `orderBy`, `select`, `options({ splits })`, `limit` y `offset`, de modo que sí existe una vía oficial para empujar límites y orden al origen sin leer tablas internas ni acceder directamente a la base de datos. No obstante, ActualQL no ofrece cursor ni garantía de instantánea: `limit`/`offset` sobre un conjunto mutable desplaza las páginas igual que la paginación por offset actual, y un total exacto exigiría una consulta adicional sobre el mismo filtro. La implementación mantiene `getTransactions` por ventanas mensuales con selección acotada porque evita un segundo camino de consulta con semántica de splits distinta sin aportar paginación real; la opción queda registrada y puede reconsiderarse si la API documenta cursores o una semántica de paginación estable.

Para reproducir medidas sintéticas (10.000, 50.000 y 100.000 filas; tres repeticiones por tamaño), ejecuta desde la raíz después de instalar dependencias:

npx vitest run services/api/tests/app.test.ts -t "records a reproducible bounded-page benchmark" --reporter=verbose

El benchmark cubre tres distribuciones: filas repartidas en doce meses, 100.000 filas concentradas en un único mes y 100.000 filas en cuatro cuentas. La prueba registra la versión de Node, la mediana de latencia, el máximo incremento de heap **muestreado durante la petición** (aproximación del pico observado con intervalo de muestreo de 1 ms, no un pico absoluto garantizado; se conserva el máximo entre repeticiones para no depender de una única ejecución ni de una lectura final tras GC) y las lecturas al repositorio por petición. Además aplica techos de regresión fijos y deliberadamente holgados para todos los escenarios: mediana por debajo de 3 s y aumento observado de heap inferior a 128 MiB; son umbrales de CI derivados con margen del benchmark sintético, no objetivos de latencia real ni una medición del trabajo interno de Actual.

**Consistencia entre páginas:** cada página se calcula de nuevo contra el almacén de Actual; no hay instantánea ni transacción de lectura que abarque varias peticiones. Si el historial cambia entre página y página (importaciones, ediciones o conciliaciones), la paginación por offset puede desplazar, omitir o repetir movimientos y el total puede variar entre peticiones. La API no promete consistencia de snapshot; para exportaciones, la interfaz consulta todas las páginas seguidas y no genera un archivo si la consulta queda incompleta.
