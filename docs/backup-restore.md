# Copias de seguridad unificadas y restauración

Los datos financieros de Actual Budget y el estado propio de Personal Budget (planificación, decisiones, patrimonio manual y justificantes) son persistencia crítica. En una instalación endurecida aprobada, puedes crear una copia cifrada desde Configuración cuando esté disponible la creación supervisada, o mediante el comando `npm run backup:actual`. Ambas opciones contienen los dos conjuntos de datos y un manifiesto versionado. No realiza una sincronización en la nube.

Si la creación del primer presupuesto está pendiente de comprobación o su estado no se puede verificar, no se realiza ninguna copia ni restauración hasta resolverla. Conserva el marcador de creación y los datos de Actual. El marcador de una creación confirmada se conserva en esta instalación y no se incluye en el archivo de copia; las cuentas, movimientos y el estado del presupuesto siguen el procedimiento de recuperación descrito aquí.

## Consultar el inventario desde Configuración

Con un presupuesto activo y una instalación Linux aprobada, **Comprobar copias locales** muestra los archivos cifrados que reconoce la aplicación en el directorio privado de copias. La lista muestra tamaños y fechas de modificación; indica si se encuentra un comprobante y si el archivo de clave cumple las condiciones básicas de presencia y permisos. Una lista parcial o no disponible no demuestra que no existan copias.

La consulta solo lee metadatos. La autenticidad y la compatibilidad de una copia se comprueban al verificarla o restaurarla. Mantén la clave original por separado.

En el modo local supervisado, cada copia reconocida caduca 15 días después de su creación, aunque hayas modificado su fecha en el sistema de archivos. Ajustes muestra la fecha prevista. El supervisor comprueba la caducidad al arrancar y cada minuto mientras está en marcha. El borrado elimina la copia y su comprobante, si existe. Para hacerlo antes de tiempo, pulsa **Borrar copia** en su fila y confirma. Si necesitas conservarla más de 15 días, guarda el archivo y su comprobante fuera del directorio local de copias. Conserva la clave de cifrado por separado.

## Crear una copia desde Configuración

Con un presupuesto activo, inicia Personal Budget para uso diario mediante `npm run start:local`. En **Configuración → Copias de seguridad y restauración**:

1. Guarda tus cambios pendientes y pulsa **Comprobar copias locales**. Si la instalación puede crear una copia supervisada, aparece **Crear copia cifrada**.
2. Pulsa **Crear copia cifrada** y revisa el aviso: se incluyen todos los presupuestos de Actual y el estado local de Personal Budget, incluidos los documentos inventariados. La aplicación y Actual se detienen temporalmente. Si no existe clave de copia y se puede crear de forma segura, el aviso lo indica.
3. Pulsa **Confirmar y crear copia**. La aplicación muestra el progreso; no es necesario detener servicios manualmente. Cerrar la pantalla no cancela una operación ya iniciada.
4. Cuando se indique **Copia cifrada creada. La aplicación vuelve a estar disponible.**, pulsa **Volver a la aplicación** para consultar el inventario actualizado. El archivo cifrado, su comprobante y la clave separada se guardan en las ubicaciones descritas abajo.

Si el resultado no se puede confirmar, pulsa **Comprobar estado**. No vuelvas a enviar la solicitud. Una copia puede estar verificada aunque la aplicación todavía no esté disponible. Si aparece **Comprobar si se puede iniciar una nueva copia**, esta acción solo consulta la disponibilidad; no inicia otra copia. Conserva los archivos y consulta [Diagnóstico](troubleshooting.md) si no se puede comprobar que sea seguro continuar.

La creación supervisada exige la instalación Linux endurecida aprobada, un presupuesto activo y un runtime diario que pueda verificar el acceso exclusivo. Si **Crear copia cifrada** no aparece, no fuerces el procedimiento: comprueba el motivo y utiliza el comando local únicamente cuando no exista una operación pendiente y se cumplan sus requisitos.

## Qué se incluye

El archivo cifrado contiene esta estructura lógica:

- actual-server-data/: volumen persistente completo del servidor Actual Budget (ACTUAL_SERVER_DATA_DIR).
- personal-budget-state/legacy/: almacenes globales anteriores a la migración.
- personal-budget-state/budgets/<clave-opaca>/: cada presupuesto local tiene sus almacenes JSON, documentos y marcador de identidad.
- backup-manifest.json: formato v4, fecha, identidad de imagen endurecida y plataforma, propietario del estado global, inventario por presupuesto, tamaños y SHA-256 de los ficheros inventariados de Personal Budget.

La whitelist de estado de Personal Budget es:

| Archivo | Contenido recuperado |
|---|---|
| app-preferences.json | Tema, idioma, estado de configuración guiada y ventana histórica de análisis |
| account-scope-preferences.json | Selección de cuentas |
| currency-preferences.json | Divisa visible, excepciones por cuenta y tipos de cambio |
| financial-intelligence-state.json | Decisiones/metadatos de revisión de hallazgos |
| financial-actions.json | Reglas/estado de alertas, preferencias de categorías, decisiones y escenarios de mejora presupuestaria |
| planning-data.json | Objetivos de ahorro, compromisos y deudas manuales con calendarios de APR programados |
| periodic-reviews.json | Historial y estado de revisiones periódicas |
| wealth-data.json | Clasificaciones patrimoniales de cuentas Actual, activos/pasivos externos, reglas de vigencia y snapshots de valoración |
| documents-index.json | Metadata versionada, estado de revisión y vínculos de justificantes locales |
| statement-inbox.json | Metadatos de la bandeja local de extractos, por presupuesto |

En los formatos particionados v3 y v4, los binarios se guardan dentro de la partición propietaria: `personal-budget-state/budgets/<clave-opaca>/documents/<uuid>.(pdf|jpg|png)`; los documentos heredados se guardan bajo `legacy/documents/`. El nombre es generado por el servidor; el índice, tamaño, firma real y SHA-256 deben coincidir. El backup no sigue rutas suministradas por usuarios.

Los archivos ausentes se registran como ausentes: no se inventa estado durante la restauración. La whitelist contiene diez almacenes JSON; la bandeja solo se admite en particiones de presupuesto v3/v4, no en estado global heredado. Los documentos se respaldan en una carpeta separada del índice para mantener el inventario binario explícito. Los ficheros que no estén referenciados por el índice provocan un fallo cerrado del backup, en lugar de quedar excluidos silenciosamente.

El contrato de la bandeja usa la raíz estricta `{version: 1, salt, entries}`. `salt` es hexadecimal minúsculo de 64 caracteres. Cada entrada estricta contiene `id` UUID único en la bandeja, `folderId` y `digest` hexadecimales de 64 caracteres, `name` (nombre de fichero de 1 a 255 caracteres, sin separadores de ruta), `format` (`csv` u `ofx`), `size` (entero de 1 a 350.000), `status` (`new`, `validating`, `prepared`, `review`, `partial`, `unknown`, `confirmed` o `imported`), `needsReview` booleano y `previewHash` opcional hexadecimal de 64 caracteres. Se rechazan campos adicionales, rutas y contenido de extractos, en lugar de copiarlos o descartarlos silenciosamente. Se admiten hasta 10.000 entradas y 16 MiB por fichero. El nombre del fichero, las huellas y el salt son metadatos potencialmente sensibles y quedan protegidos por el cifrado del backup.

## Qué se excluye deliberadamente

- El archivo privado `.env` y la configuración secreta externa al volumen de Actual.
- La clave de backup, que se guarda separada del archivo cifrado.
- El contenido no inventariado de ACTUAL_DATA_DIR que pertenece al espacio de trabajo/caché de @actual-app/api; no se copia indiscriminadamente ese directorio.
- Importaciones temporales, extractos intermedios, logs, node_modules, cachés, imágenes Docker y modelos locales de Ollama.
- Rutas de carpetas autorizadas y extractos originales de la bandeja: las autorizaciones y la vigilancia solo viven en memoria de la API. No guardar esos datos en el volumen completo de Actual ni en otros almacenes inventariados, que se respaldan por separado.
- Datos externos a este checkout que no estén en el volumen persistente del servidor Actual.

El volumen de Actual se incluye completo y puede contener sus datos internos de autenticación. La copia cifrada es información sensible: no la compartas ni la subas a servicios externos.

La exclusión de los ficheros no inventariados evita incorporar accidentalmente credenciales, cachés o datos internos del cliente Actual. Si una nueva funcionalidad añade un almacén persistente de Personal Budget, debe añadirse a APP_STATE_FILE_NAMES, al validador del backup y a este inventario antes de considerarla recuperable.

## Crear una copia consistente mediante el comando local

1. Cierra Personal Budget con Ctrl+C (npm run start:local, npm run dev:api o el proceso que esté utilizando el puerto local de la API). El comando de backup comprueba que APP_HOST:APP_PORT no acepta conexiones y falla antes de modificar nada si la API sigue activa.
2. Comprueba que la instalación endurecida aprobada está en ejecución y hay espacio. El comando verifica la imagen exacta y la configuración antes de detenerla.
3. Ejecuta desde la raíz del repositorio:

   ~~~bash
   npm run backup:actual
   ~~~

4. El script detiene el servicio Actual, copia el volumen, el estado legado y todas las particiones inventariadas, crea el manifiesto v4, empaqueta y valida rutas/tipos, cifra el paquete con AES-256-GCM y escribe un checksum SHA-256. Después vuelve a iniciar únicamente el mismo contenedor aprobado y comprueba que responde.
5. El archivo se guarda en .local/hardened/backups/personal-budget-<fecha>-<identificador>.tar.gz.enc, acompañado de .sha256.

Los datos aprobados, el estado de aplicación, las copias y su clave se mantienen en `.local/hardened`. El comando comprueba la configuración de la instalación y usa una operación exclusiva. El supervisor aplica la caducidad a los archivos reconocidos cuando se ejecuta la aplicación. No cambies rutas ni permisos para intentar copiar un volumen anterior.

El directorio `.local/hardened/actual-api` no sustituye al volumen de Actual: contienen datos distintos.

## Clave y protección

La clave aleatoria de 32 bytes se crea en la primera copia y se guarda separada del archivo, en .local/hardened/backup-key.bin. El archivo no se incluye en el backup ni se imprime en argumentos o logs. Conserva una copia independiente de la clave en un gestor de contraseñas o soporte seguro, separado de las copias, y comprueba que puedes recuperarla.

Perder la clave impide descifrar todas las copias creadas con ella. No la reemplaces por una nueva esperando recuperar archivos antiguos. La rotación requiere conservar la clave antigua hasta que sus backups hayan caducado o se hayan migrado y verificado con la nueva clave.

Los permisos locales restringen el acceso a la clave, al paquete y a los archivos temporales. SHA-256 detecta corrupción del archivo cifrado; AES-256-GCM autentica el contenido completo del paquete, incluido el volumen de Actual, y detecta una clave incorrecta o manipulación. El manifiesto registra hashes individuales de los ficheros de estado y documentos inventariados de Personal Budget, no de cada fichero ni movimiento de Actual.

## Comprobar una copia antes de restaurar

Cierra la API de Personal Budget y conserva la copia v4 y su fichero `.sha256` en la carpeta privada de copias. Con la clave original configurada y el entorno de Actual aprobado disponible, ejecuta el comando con el nombre de tu archivo.

~~~bash
npm run verify:backup -- .local/hardened/backups/personal-budget-FECHA-ID.tar.gz.enc
~~~

El comando verifica el archivo cifrado, el manifiesto, el inventario y la compatibilidad de imagen y plataforma para una restauración completa. Extrae los datos en un directorio temporal privado y lo elimina al terminar. No detiene Actual ni sustituye los datos de la instalación. Si falla, conserva el archivo, su comprobante y la clave. Para comprobar que los saldos y documentos se recuperan correctamente hace falta un ensayo de restauración en un entorno aislado.

## Restaurar desde Configuración

1. Guarda tus cambios pendientes y abre **Configuración → Copias de seguridad y restauración**. Pulsa **Comprobar copias locales**.
2. Pulsa **Restaurar copia** en la fila de la copia cifrada que quieras recuperar. La restauración completa requiere una copia v4 con comprobante y con el presupuesto activo, además de la misma imagen y plataforma aprobadas.
3. Pulsa **Confirmar y restaurar**. El supervisor pausa la aplicación, crea y verifica una copia cifrada del estado actual, y comprueba la copia elegida antes de sustituir el volumen de Actual y el estado de Personal Budget.
4. Cuando se confirme la restauración, pulsa **Volver a la aplicación** y comprueba los movimientos, saldos y justificantes. La copia cifrada previa aparecerá en el inventario con su propia fecha de caducidad de 15 días.

La aplicación vuelve a descargar los presupuestos desde el volumen restaurado a una caché nueva. Conserva la caché anterior en una carpeta privada `actual-api.pre-restore-*`, junto con las carpetas de recuperación del volumen y del estado previo. Para completar la operación desde Configuración, el presupuesto activo debe poder descargarse con la configuración de Actual de la instalación. Si requiere una contraseña de cifrado adicional propia de Actual, utiliza el procedimiento local. La caducidad del inventario se aplica a los archivos cifrados y sus comprobantes.

Si la copia elegida no supera la validación, se vuelve a iniciar la aplicación con los datos anteriores. Si se pierde la confirmación del resultado, consulta **Comprobar estado** y conserva los archivos de recuperación.

## Restaurar mediante el comando local

La restauración completa se realiza mediante el comando local, sustituye datos y requiere confirmación explícita. Antes de restaurar, conserva una copia cifrada reciente y verificada de los datos actuales junto con su clave; este comando no crea automáticamente esa copia cifrada previa. Solo admite una copia v4 con identidad de la misma imagen endurecida y plataforma aprobadas.

**La restauración completa no está disponible sobre una instalación cuya caché local de Actual contiene archivos no inventariados o no verificables.** Una copia antigua de la base de datos del cliente podría sincronizar cambios posteriores a la copia restaurada. El comando comprueba esta condición antes de detener Actual o sustituir los datos. Si la detecta, conserva la instalación, la copia cifrada y la clave: no borres la caché ni fuerces el arranque. Utiliza una instalación aislada con caché vacía para restaurar el volumen completo. La verificación del archivo y la recuperación selectiva del estado de Personal Budget no sustituyen los movimientos de Actual.

Una copia de un digest anterior, incluso de Actual 26.12.0 endurecido, no se puede restaurar como volumen completo sobre el nuevo digest. Conserva el archivo original, su comprobante y la clave; no alteres su procedencia. Coloca el archivo y su comprobante `.sha256` en la carpeta privada de copias, conserva la clave original y cierra Personal Budget antes de ejecutar (sustituye el nombre por el de tu copia):

~~~bash
npm run restore:actual -- .local/hardened/backups/personal-budget-FECHA-ID.tar.gz.enc --confirm-data-restore
~~~

Antes de parar Actual o sustituir cualquier fichero, el script:

1. Comprueba el checksum y la etiqueta de autenticación AES-GCM.
2. Descifra en un directorio temporal privado.
3. Rechaza miembros con rutas inseguras, enlaces o tipos especiales.
4. Rechaza manifiestos ausentes, malformados, sin procedencia endurecida o cuya imagen y plataforma no coinciden.
5. Comprueba que los ficheros y documentos inventariados de Personal Budget coinciden exactamente con el manifiesto (nombre, tamaño y SHA-256) y que los almacenes JSON correspondientes son válidos.

Después detiene Actual, conserva el directorio de datos anterior y una copia separada de los almacenes JSON y la carpeta documental existentes, instala el volumen, los almacenes y los binarios documentales del backup y vuelve a iniciar Actual. Si el servicio no arranca, el procedimiento conserva la copia fallida, intenta recuperar el volumen y los almacenes anteriores en disco y deja Actual detenido. No inicia una imagen anterior ni intenta una recuperación automática en otro runtime. Las copias *.pre-restore-* se conservan para inspección; no las borres hasta comprobar la restauración.

Tras validar el manifiesto y sus hashes, la restauración migra la copia temporal de cada `statement-inbox.json`: las entradas cuyo `status` no sea `imported` pasan a `status: "review"`, `needsReview: true` y pierden `previewHash`. El salt, las identidades y los demás metadatos se conservan; las entradas `imported` se conservan sin cambios. La copia cifrada original no cambia y el rollback recupera el estado previo sin aplicar esta migración. Tras restaurar o reiniciar la API, la vigilancia queda pausada y hay que volver a autorizar las carpetas; no se reanudan reintentos automáticamente.

La API de Personal Budget debe permanecer detenida hasta que termine la restauración. El directorio local de @actual-app/api debe contener únicamente los almacenes explícitos del estado legado y los documentos que figuran en su índice. No se reutiliza, mueve ni elimina una caché no inventariada. Antes de iniciar Actual se vuelve a comprobar esta condición. Si aparece contenido no verificable durante la operación, el procedimiento no inicia Actual. Intenta recuperar el volumen anterior en disco; si tampoco se puede verificar la caché antes de recuperar los almacenes de Personal Budget, deja esa recuperación incompleta y conserva tanto el estado instalado como la copia de seguridad previa, sin eliminar los archivos no inventariados.

### Recuperar solo el estado de Personal Budget, sin movimientos de Actual (v3 y v4)

Admite exclusivamente copias autenticadas en los formatos v3 y v4. Recupera las preferencias, la planificación, las decisiones, el patrimonio manual y los justificantes de un único presupuesto; no recupera los movimientos ni el volumen de Actual. Requiere que exista ya una partición endurecida cuyo marcador corresponda a la clave opaca elegida.

Antes de detener la API, consulta `GET http://127.0.0.1:3000/api/v1/budgets` y anota la clave opaca del presupuesto deseado (64 caracteres hexadecimales en minúsculas). Detén Personal Budget. Comprueba el nombre del archivo, su comprobante `.sha256` y la clave de cifrado original. Sustituye los dos valores del ejemplo por los tuyos antes de ejecutar:

~~~bash
ARCHIVO='.local/hardened/backups/personal-budget-FECHA-ID.tar.gz.enc'
CLAVE_PRESUPUESTO='SUSTITUIR_POR_CLAVE_OPACA'
npm run restore:actual -- "$ARCHIVO" --confirm-data-restore --budget-key "$CLAVE_PRESUPUESTO"
~~~

Para recuperar únicamente esta partición desde una copia v3/v4 anterior o externa, conserva el archivo con su nombre original, el comprobante `.sha256` junto a él y la clave de cifrado original de esa copia. Sustituye las tres rutas o valores de este ejemplo:

~~~bash
ARCHIVO='/ruta/privada/personal-budget-FECHA-ID.tar.gz.enc'
CLAVE_PRESUPUESTO='SUSTITUIR_POR_CLAVE_OPACA'
CLAVE_CIFRADO='/ruta/privada/backup-key.bin'
npm run restore:actual -- "$ARCHIVO" --confirm-data-restore --budget-key "$CLAVE_PRESUPUESTO" --key-file "$CLAVE_CIFRADO"
~~~

El archivo de origen y su clave no se modifican. El comando verifica checksum, autenticación, manifiesto e inventario completo. Después aplica la misma migración de revisión a la bandeja seleccionada y reemplaza atómicamente solo `APP_STATE_DIR/budgets/<clave-opaca>`, conservando una copia previa de esa partición. No detiene ni reemplaza Actual, no modifica el estado legado ni cambia el marcador de propiedad, y deja intactas las particiones de los demás presupuestos. No admite restauración selectiva desde v1/v2 porque esos manifiestos no contienen identidad de presupuesto.

### Compatibilidad de backups v1/v2

Los backups v1/v2 mantienen su significado histórico de estado global, pero no identifican una partición de presupuesto ni acreditan la procedencia de la imagen endurecida. No se admiten para una restauración completa o selectiva. Igualmente, v3 no permite una restauración completa sin procedencia endurecida; sí puede recuperar una partición existente como se explica arriba.

Conserva las copias antiguas y sus claves. No las conviertas, sobrescribas ni arranques un runtime anterior para intentar recuperar los datos.

## Verificar la recuperación

Conserva la clave por separado y verifica el inventario financiero y documental restaurado antes de volver al uso habitual. No sobrescribas tus copias originales ni elimines las copias de seguridad previas hasta confirmar la recuperación.
