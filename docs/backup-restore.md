# Copias de seguridad unificadas y restauración

Los datos financieros de Actual Budget y el estado propio de Personal Budget (planificación, decisiones, patrimonio manual y justificantes) son persistencia crítica. El comando npm run backup:actual crea una única copia cifrada que contiene ambos conjuntos y un manifiesto versionado. No realiza una sincronización en la nube.

## Qué se incluye

El archivo cifrado contiene esta estructura lógica:

- actual-server-data/: volumen persistente completo del servidor Actual Budget (ACTUAL_SERVER_DATA_DIR).
- personal-budget-state/legacy/: almacenes globales anteriores a la migración.
- personal-budget-state/budgets/<clave-opaca>/: cada presupuesto local tiene sus almacenes JSON, documentos y marcador de identidad.
- backup-manifest.json: formato v3, fecha, propietario del legado, inventario por presupuesto, tamaños y SHA-256 por fichero.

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
| statement-inbox.json | Metadatos de estado de la futura bandeja de extractos, por presupuesto |

En schema v3, los binarios se guardan dentro de la partición propietaria: `personal-budget-state/budgets/<clave-opaca>/documents/<uuid>.(pdf|jpg|png)`; los documentos heredados se guardan bajo `legacy/documents/`. El nombre es generado por el servidor; el índice, tamaño, firma real y SHA-256 deben coincidir. El backup no sigue rutas suministradas por usuarios.

Los archivos ausentes se registran como ausentes: no se inventa estado durante la restauración. La whitelist contiene diez almacenes JSON; la bandeja solo se admite en particiones de presupuesto v3, no en estado global heredado. Los documentos se respaldan en una carpeta separada del índice para mantener el inventario binario explícito. Los ficheros que no estén referenciados por el índice provocan un fallo cerrado del backup, en lugar de quedar excluidos silenciosamente.

El contrato de la bandeja usa la raíz estricta `{version: 1, salt, entries}`. `salt` es hexadecimal minúsculo de 64 caracteres. Cada entrada estricta contiene `id` UUID único en la bandeja, `folderId` y `digest` hexadecimales de 64 caracteres, `name` (nombre de fichero de 1 a 255 caracteres, sin separadores de ruta), `format` (`csv` u `ofx`), `size` (entero de 1 a 350.000), `status` (`new`, `validating`, `prepared`, `review`, `partial`, `unknown`, `confirmed` o `imported`), `needsReview` booleano y `previewHash` opcional hexadecimal de 64 caracteres. Se rechazan campos adicionales, rutas y contenido de extractos, en lugar de copiarlos o descartarlos silenciosamente. Se admiten hasta 10.000 entradas y 16 MiB por fichero. El nombre del fichero, las huellas y el salt son metadatos potencialmente sensibles y quedan protegidos por el cifrado del backup.

## Qué se excluye deliberadamente

- .env, contraseñas, tokens, claves de cifrado y otros secretos.
- La clave de backup, que se guarda separada del archivo cifrado.
- El contenido no inventariado de ACTUAL_DATA_DIR que pertenece al espacio de trabajo/caché de @actual-app/api; no se copia indiscriminadamente ese directorio.
- Importaciones temporales, extractos intermedios, logs, node_modules, cachés, imágenes Docker y modelos locales de Ollama.
- Rutas de carpetas autorizadas y extractos originales de la bandeja: las autorizaciones y la vigilancia solo viven en memoria de la API. No guardar esos datos en el volumen completo de Actual ni en otros almacenes inventariados, que se respaldan por separado.
- Datos externos a este checkout que no estén en el volumen persistente del servidor Actual.

La exclusión de los ficheros no inventariados evita incorporar accidentalmente credenciales, cachés o datos internos del cliente Actual. Si una nueva funcionalidad añade un almacén persistente de Personal Budget, debe añadirse a APP_STATE_FILE_NAMES, a la validación/fixture de backup y a este inventario antes de considerarla recuperable.

## Crear una copia consistente

1. Cierra Personal Budget con Ctrl+C (npm run start:local, npm run dev:api o el proceso que esté utilizando el puerto local de la API). El comando de backup comprueba que APP_HOST:APP_PORT no acepta conexiones y falla antes de modificar nada si la API sigue activa.
2. Comprueba que Docker/Actual está disponible y que hay espacio.
3. Ejecuta desde la raíz del repositorio:

   ~~~bash
   npm run backup:actual
   ~~~

4. El script detiene el servicio Actual, copia el volumen, el estado legado y todas las particiones inventariadas, crea el manifiesto v3, empaqueta y valida rutas/tipos, cifra el paquete con AES-256-GCM y escribe un checksum SHA-256. Después vuelve a iniciar Actual y comprueba que responde.
5. El archivo se guarda en .local/backups/personal-budget-<fecha>.tar.gz.enc, acompañado de .sha256.

ACTUAL_SERVER_DATA_DIR controla la ruta montada por Compose y la ruta leída por el backup. ACTUAL_DATA_DIR identifica la caché del SDK oficial de Actual y conserva, solo como legado, los antiguos almacenes globales de Personal Budget. APP_STATE_DIR contiene las particiones por presupuesto. BACKUP_DIR, BACKUP_ENCRYPTION_KEY_FILE y BACKUP_RETENTION_DAYS controlan el destino, la clave y la retención. Las rutas relativas se resuelven desde la raíz del repositorio.

El backup exige que el servidor API esté parado para no competir con las escrituras atómicas. No uses el directorio .local/actual-api como sustituto del volumen de Actual: contienen datos diferentes y ambos quedan cubiertos solo por la copia unificada.

## Clave y protección

La clave aleatoria de 32 bytes se crea en la primera copia y se guarda separada del archivo, en .local/backup-key.bin por defecto. Puede cambiarse con BACKUP_ENCRYPTION_KEY_FILE; es preferible una ruta protegida fuera del checkout. El archivo no se incluye en el backup ni se imprime en argumentos o logs. Conserva una copia independiente de la clave en un gestor de contraseñas o soporte seguro y comprueba que puedes recuperarla.

Perder la clave impide descifrar todas las copias creadas con ella. No la reemplaces por una nueva esperando recuperar archivos antiguos. La rotación requiere conservar la clave antigua hasta que sus backups hayan caducado o se hayan migrado y verificado con la nueva clave.

Los permisos locales restringen el acceso a la clave, al paquete y a los archivos temporales. SHA-256 detecta corrupción del archivo cifrado; AES-256-GCM autentica el contenido y detecta una clave incorrecta o manipulación.

## Restaurar

La restauración sustituye datos y requiere confirmación explícita. Cierra Personal Budget antes de ejecutar:

~~~bash
npm run restore:actual -- .local/backups/personal-budget-YYYYMMDDTHHMMSSZ.tar.gz.enc --confirm-data-restore
~~~

Antes de parar Actual o sustituir cualquier fichero, el script:

1. Comprueba el checksum y la etiqueta de autenticación AES-GCM.
2. Descifra en un directorio temporal privado.
3. Rechaza miembros con rutas inseguras, enlaces o tipos especiales.
4. Rechaza manifiestos ausentes, malformados o con una versión no soportada.
5. Comprueba que los archivos restaurables coinciden exactamente con el manifiesto (nombre, tamaño y SHA-256) y que contienen JSON válido.

Después detiene Actual, conserva el directorio de datos anterior y una copia separada de los almacenes JSON y la carpeta documental existentes, instala el volumen, los almacenes y los binarios documentales del backup y vuelve a iniciar Actual. Si el servicio no arranca, el procedimiento intenta recuperar el volumen y los almacenes anteriores y reinicia el servicio con el estado previo. Las copias *.pre-restore-* se conservan para inspección; no las borres hasta comprobar la restauración.

Tras validar el manifiesto y sus hashes, la restauración migra la copia temporal de cada `statement-inbox.json`: las entradas cuyo `status` no sea `imported` pasan a `status: "review"`, `needsReview: true` y pierden `previewHash`. El salt, las identidades y los demás metadatos se conservan; las entradas `imported` se conservan sin cambios. La copia cifrada original no cambia y el rollback recupera el estado previo sin aplicar esta migración. Tras restaurar o reiniciar la API, la vigilancia queda pausada y hay que volver a autorizar las carpetas; no se reanudan reintentos automáticamente.

La API de Personal Budget debe permanecer detenida hasta que termine la restauración. No se sobrescribe el directorio de caché completo de @actual-app/api: solo se reemplazan los almacenes explícitos del estado legado y las particiones de APP_STATE_DIR, mientras que los datos del servidor Actual se restauran desde su propio volumen.

### Restaurar solo un presupuesto (schema v3)

Antes de detener la API, consulta `GET http://127.0.0.1:3000/api/v1/budgets` y anota la clave opaca del presupuesto deseado. Detén Personal Budget y ejecuta:

~~~bash
npm run restore:actual -- .local/backups/personal-budget-YYYYMMDDTHHMMSSZ.tar.gz.enc --confirm-data-restore --budget-key <clave-opaca>
~~~

El comando verifica checksum, autenticación, manifiesto e inventario completo. Después aplica la misma migración de revisión a la bandeja seleccionada y reemplaza atómicamente solo `APP_STATE_DIR/budgets/<clave-opaca>`, conservando una copia previa de esa partición. No detiene ni reemplaza Actual, no modifica el estado legado ni cambia el marcador de propiedad, y deja intactas las particiones de los demás presupuestos. No admite restauración selectiva desde v1/v2 porque esos manifiestos no contienen identidad de presupuesto.

### Compatibilidad de backups v1/v2

Los backups v1/v2 mantienen su significado histórico de estado global. La restauración completa los instala en el área heredada `ACTUAL_DATA_DIR`; el primer presupuesto local que se active después puede reclamar esos datos una sola vez mediante el marcador de propiedad. No se asigna automáticamente a todos los presupuestos.

Para evitar una restauración cruzada, el restore v1/v2 falla de forma cerrada si `APP_STATE_DIR/budgets/` ya contiene particiones o si existe un marcador de propietario heredado. En ese caso conserva los archivos sin modificar; primero debe resolverse la pertenencia del estado o utilizarse un backup v3. Los backups v1/v2 no permiten identificar qué presupuesto poseía el estado original.

## Validación automatizada y límites

La aceptación de CI utiliza un servidor Actual fijado a una versión concreta, dos particiones sintéticas, diez almacenes JSON por presupuesto, valoraciones diferenciadas, dos justificantes PDF y un estado legado. Genera el backup cifrado, rechaza una clave incorrecta, restaura selectivamente un presupuesto sin alterar el otro, elimina los datos sintéticos y valida la restauración completa. Después compara el inventario de Actual, ambos conjuntos de almacenes, la revisión de la bandeja y la integridad de los justificantes.

Esta comprobación automatizada no equivale a una restauración manual de un backup personal ni acredita que se haya ejecutado el flujo dentro de una distribución WSL2 concreta. Antes de depender del sistema en el entorno de uso, conserva la clave por separado y ejecuta una restauración de ensayo en una instancia aislada con datos sintéticos.

La prueba npm run test:backup:acceptance -- roundtrip es destructiva para .local/actual-server-data, APP_STATE_DIR y los almacenes heredados inventariados. Solo debe ejecutarse en el runner de CI o en un checkout desechable con un servidor Actual sintético; nunca en el directorio con el presupuesto personal.
