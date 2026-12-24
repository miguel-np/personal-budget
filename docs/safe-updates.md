# Actual Budget: actualización segura y recuperación

## Política de actualización

El `.env` de una instalación nueva fija la imagen oficial de Actual 26.10.0 por digest. Las instalaciones existentes conservan la referencia configurada o, si no tenían una, el mismo origen `actualbudget/actual-server:26.10.0` de Compose. La versión objetivo sigue siendo 26.12.0. El actualizador resuelve las etiquetas semánticas exactas a los digest aprobados en [la matriz de compatibilidad](update-compatibility.json). Si se indica un digest explícito, debe coincidir con la matriz. Compose construye el servidor con parches locales a partir de esa base oficial. El actualizador coteja la referencia configurada con la base declarada en la etiqueta del contenedor activo; esa comprobación no certifica el digest de la imagen construida.

La matriz exige las transiciones 26.10.0 → 26.11.0 y 26.11.0 → 26.12.0. La evidencia histórica de esas transiciones corresponde a las imágenes oficiales; no garantiza la compatibilidad de cualquier compilación local con parches. Si el servidor sigue en 26.10.0, completa primero el paso a 26.11.0. Consulta la [guía de instalación](installation.md) para los dos pasos.

La matriz enumera transiciones concretas validadas por una prueba de aceptación aislada. No se infiere compatibilidad porque una versión sea numéricamente más reciente. Para introducir otra transición hay que añadir una prueba real desde la versión origen a la destino, pasar la CI y revisar el impacto de migraciones. En una actualización fallida después de arrancar el nuevo contenedor, no se promete que volver a una imagen antigua sea seguro.

## Preflight

Desde la raíz del repositorio en WSL2:

    npm run update:actual -- preflight --to actualbudget/actual-server:26.12.0

El comando comprueba que la base configurada coincide con la base declarada por el contenedor, que la instancia local responde, que hay espacio libre suficiente y que la transición semántica exacta está en la matriz. No detiene el servicio ni cambia los datos. Si ACTUAL_IMAGE está exportada en el shell, hay que hacer unset ACTUAL_IMAGE y usar .env para que la configuración persistente no quede eclipsada por una variable externa.

## Aplicar una actualización

    npm run update:actual -- update --to actualbudget/actual-server:26.12.0 --confirm

Detén antes la API de Personal Budget, como exige el [procedimiento de copias de seguridad](backup-restore.md). El comando vuelve a ejecutar preflight, crea una copia cifrada, verifica el SHA-256, autentica AES-256-GCM y comprueba las rutas y los tipos del archivo. Después configura la base de destino y construye el servidor con sus parches locales; Docker verifica el digest de esa base al descargarla. Tras arrancar, el actualizador exige que Actual responda en localhost y coteja la referencia de base declarada por el contenedor. El estado de actualización, la configuración y las instrucciones de recuperación conservan las referencias de base, incluido su digest cuando figura. El backup cifrado se conserva siguiendo la retención configurada.

Si la construcción falla antes de intentar iniciar el contenedor destino, el script restaura la configuración anterior e intenta reconstruir y reiniciar esa versión. Si se ha intentado arrancar el destino y no pasa readiness, el script detiene Actual y conserva la configuración de la versión destino y el backup verificado; no arranca automáticamente la imagen anterior ni restaura datos, porque la versión nueva podría haber migrado el almacenamiento.

## Recuperación explícita tras una actualización fallida

La recuperación de datos es una operación destructiva y debe elegirse conscientemente. Desde la raíz de la instalación que actualizaste, abre `.local/update-state.json` y comprueba el estado y el paso fallido. El archivo registra estos valores, sin credenciales ni movimientos:

- **`backupArchive`**: ruta de la copia cifrada anterior a esa actualización. Usa esa ruta, aunque se encuentre en un directorio personalizado (`BACKUP_DIR`); no reconstruyas el nombre a partir de la fecha.
- **`previousImage`**: referencia de la base anterior. Cópiala completa, incluido el digest si aparece. No la sustituyas por otra etiqueta, por la versión destino ni por la imagen experimental endurecida.

Contrasta ambos valores con la orden de recuperación que imprime el actualizador, si está disponible. Si los valores no coinciden, falta el estado o no tienes la copia y su clave, no continúes. Detén la API de Personal Budget y, en la misma terminal, quita `ACTUAL_IMAGE` del entorno si la habías exportado; conserva la referencia persistente de `.env`. Sustituye los marcadores por los valores exactos y conserva las comillas (si la ruta contiene comillas simples, escápalas según la sintaxis de tu shell):

    npm run update:actual -- restore-backup --backup '<backupArchive>' --to-image '<previousImage>' --confirm-data-restore

La orden verifica la copia, la base anterior y la configuración contra el estado registrado. Solo admite una actualización completada, pendiente de recuperación o una restauración explícita que se pueda reintentar. Comprueba la copia cifrada, configura la base anterior, registra el inicio de la recuperación y **reconstruye el servidor antes de mover los datos**. Después ejecuta la [restauración](backup-restore.md), que conserva una copia adicional de los directorios reemplazados. Al terminar comprueba que Actual responde y declara la base esperada. Si falla, conserva la copia y la clave; revisa el estado y reintenta solo con los mismos valores registrados. No borres copias ni directorios de datos.

La restauración de datos no es lo mismo que revertir el código de Personal Budget o la configuración de Docker. Una restauración devuelve el volumen de Actual al punto del backup y puede eliminar todos los movimientos nuevos que se hayan escrito después. No la ejecutes sin revisar el backup y aceptar explícitamente esa pérdida.

## Qué comprobar después

Antes de utilizar el presupuesto normal, abre Actual y comprueba cuentas, categorías, movimientos, fechas, importes y saldos. Revisa también el resultado de las transferencias, las transacciones divididas y las importaciones. Que el servicio responda y declare la base esperada no demuestra por sí solo que tu inventario financiero esté completo.

Actual Budget, el adaptador, la API web, las dependencias de Node y Ollama/modelo son componentes distintos. Actualizar la imagen del servidor no actualiza automáticamente las dependencias npm ni el modelo local. Mantén los lockfiles y las versiones fijados y actualiza una pieza cada vez.

## Digest de imagen y versiones del proyecto

- **Digest de la imagen.** Para incorporar una publicación de Actual, registra el digest del índice publicado por el repositorio oficial, analiza sus paquetes y verifica las transiciones con datos sintéticos. Actualiza la referencia inicial de `.env.example` y las referencias de CI cuando cambie la ruta aprobada. No cambies el origen heredado como forma de actualizar instalaciones existentes. Dependabot omite el servidor y su SDK para que se actualicen juntos con este procedimiento.
- **Versiones de Personal Budget:** el [corte de versión del proyecto](../CONTRIBUTING.md#cortes-de-versión) no cambia la imagen ni los datos de Actual. Sigue esta guía para actualizar el servidor y su SDK conjuntamente.

## Instalaciones existentes y permisos del volumen

Conserva `.env`, `.local` y cualquier ruta personalizada de datos. No cambies `ACTUAL_IMAGE` ni la propiedad del volumen para adoptar estas mejoras. El Compose oficial mantiene el mismo directorio de datos, el usuario predeterminado de la imagen y los permisos anteriores. El actualizador fija el destino únicamente al aplicar una transición aprobada, después de verificar la copia cifrada.

Si la copia de seguridad no puede leer el directorio de Actual o no se puede reiniciar el servicio, detén la actualización. Conserva las copias existentes y revisa la ruta y los permisos desde la cuenta con la que administras esa instalación. No borres datos ni cambies permisos recursivamente para continuar.

La CI conserva los informes Trivy de cada imagen fijada y bloquea detecciones nuevas de gravedad alta o crítica con corrección disponible. El [inventario de la auditoría](auditoria-imagenes.csv) sirve de referencia inicial por versión, paquete y ubicación. Revisa las alertas existentes con la evidencia de aplicabilidad antes de aceptar una imagen posterior.

La [imagen experimental endurecida de Actual](hardened-actual.md) es distinta del servidor con parches locales que construye Compose. Se limita a la validación con datos sintéticos; no es una opción de actualización ni de recuperación.

### Parches locales del servidor

`ACTUAL_IMAGE` identifica la base oficial por versión y digest. Docker Compose con BuildKit construye el servidor desde `infrastructure/actual/runtime`. Conserva el punto de entrada y el volumen de datos. Sustituye http-cache-semantics 4.2.0 por 4.3.0 en npm y también en la aplicación 26.10.0. En 26.10.0 y 26.11.0 sustituye Axios por 1.21.0. BuildKit verifica los archivos de npm por SHA-256 antes de la extracción sin red. La primera compilación requiere acceso a Docker Hub y al registro de npm.

En instalaciones existentes, conserva una copia cifrada verificada y ejecuta `docker compose up -d --build --wait actual` con la versión actual fijada antes de iniciar una transición. La CI conserva los informes de las bases y verifica el identificador, la base, los paquetes y las alertas de cada imagen construida contra el inventario original.
