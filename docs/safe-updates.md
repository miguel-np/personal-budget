# Actual Budget: actualización segura y recuperación

## Política de actualización

Compose conserva actualbudget/actual-server:26.10.0 como imagen de origen predeterminada. Es deliberado: no debe cambiarse el fallback a 26.11.0, porque eso permitiría que un docker compose up directo saltara el preflight y el backup cifrado. Compose admite una referencia ACTUAL_IMAGE opcional en .env; el script safe-update la escribe solo después de verificar el backup cifrado.

Se admiten referencias del repositorio oficial con una etiqueta semántica exacta, opcionalmente fijadas a un digest SHA-256:

    actualbudget/actual-server:26.11.0
    actualbudget/actual-server:26.11.0@sha256:<64-caracteres-hexadecimales>

El marcador del segundo ejemplo debe sustituirse por el digest real publicado para esa etiqueta en el registro oficial. No se admiten latest, etiquetas flotantes, otros repositorios, algoritmos de digest distintos ni digests mal formados. Docker verifica criptográficamente el digest durante el pull; safe-update conserva y compara la referencia completa configurada y ejecutada. La versión semántica de la etiqueta, no el digest, se utiliza para consultar la matriz de compatibilidad. El digest fija el contenido exacto de la imagen, pero no demuestra por sí solo que una transición entre versiones sea compatible.

No se resuelve automáticamente una etiqueta a su digest: el operador debe obtener y revisar el digest del registro de confianza y proporcionar explícitamente la referencia completa. La matriz sigue exigiendo transiciones concretas verificadas en `docs/update-compatibility.json`. La transición 26.10.0 → 26.11.0 está verificada mediante la aceptación sintética de CI (PR #139, run 712): inventario, ediciones parciales, transferencias, divisiones, restauración del backup y recuperación tras fallo inyectado. Los comandos ordinarios pueden aplicarla tras repetir el preflight y crear/verificar el backup local. Los ejemplos de esta guía validan la transición desde una instalación existente en 26.10.0 hacia 26.11.0; el archivo .env y el contenedor en ejecución deben reflejar esa versión de origen. Si ya usas 26.11.0, no ejecutes esa actualización: no hay transición que aplicar.

La matriz enumera transiciones concretas validadas por una prueba de aceptación aislada. No se infiere compatibilidad porque una versión sea numéricamente más reciente. Para introducir otra transición hay que añadir una prueba real desde la versión origen a la destino, pasar la CI y revisar el impacto de migraciones. En una actualización fallida después de arrancar el nuevo contenedor, no se promete que volver a una imagen antigua sea seguro.

## Preflight

Desde la raíz del repositorio en WSL2:

    npm run update:actual -- preflight --to actualbudget/actual-server:26.11.0

Para fijar también el contenido exacto, sustituye la referencia anterior por la etiqueta más el digest SHA-256 verificado:

    npm run update:actual -- preflight --to 'actualbudget/actual-server:26.11.0@sha256:<64-caracteres-hexadecimales>'

El comando comprueba que la imagen configurada coincide con la ejecutada, que la instancia local responde, que hay espacio libre suficiente y que la transición semántica exacta está en la matriz. No detiene el servicio ni cambia los datos. Si ACTUAL_IMAGE está exportada en el shell, hay que hacer unset ACTUAL_IMAGE y usar .env para que la configuración persistente no quede eclipsada por una variable externa.

## Aplicar una actualización

    npm run update:actual -- update --to actualbudget/actual-server:26.11.0 --confirm

O, con una referencia fijada:

    npm run update:actual -- update --to 'actualbudget/actual-server:26.11.0@sha256:<64-caracteres-hexadecimales>' --confirm

El comando vuelve a ejecutar preflight, crea una copia cifrada con el procedimiento de backup existente, verifica el SHA-256, autentica AES-256-GCM, comprueba las rutas y los tipos del archivo y solo entonces hace pull y cambia la imagen. Docker rechaza el pull si el contenido no coincide con el digest solicitado. Tras arrancar, safe-update exige que Actual responda en localhost y verifica la referencia completa de la imagen activa. El estado de actualización, la configuración y las instrucciones de recuperación conservan la referencia completa, incluido el digest. El backup cifrado se conserva siguiendo la retención configurada.

Si pull falla antes de iniciar el contenedor destino, el script restaura la configuración anterior e intenta reiniciar esa versión. Si se ha intentado arrancar el destino y no pasa readiness, el script detiene Actual y conserva la configuración de la versión destino y el backup verificado; no arranca automáticamente la imagen anterior ni restaura datos, porque la versión nueva podría haber migrado el almacenamiento.

## Recuperación explícita tras una actualización fallida

La recuperación de datos es una operación destructiva y debe elegirse conscientemente. El estado local de la operación (.local/update-state.json) registra las referencias completas de las imágenes, el paso fallido y la ruta del backup, sin credenciales ni movimientos.

    npm run update:actual -- restore-backup --backup .local/backups/actual-server-YYYYMMDDTHHMMSSZ.tar.gz.enc --to-image actualbudget/actual-server:26.10.0 --confirm-data-restore

Si la imagen origen estaba fijada a digest, utiliza exactamente esa referencia en `--to-image`; no la sustituyas por una etiqueta sin digest. La orden solo acepta el backup registrado de esa actualización, la imagen origen registrada y el indicador explícito --confirm-data-restore. Primero configura la imagen origen y después invoca el restore cifrado; el script de restauración preserva el directorio reemplazado como copia de seguridad adicional. Si la copia de seguridad, la clave o la restauración fallan, no se debe borrar ninguna copia ni carpeta de datos.

La restauración de datos no es lo mismo que revertir el código de Personal Budget o la configuración de Docker. Una restauración devuelve el volumen de Actual al punto del backup y puede eliminar todos los movimientos nuevos que se hayan escrito después. No la ejecutes sin revisar el backup y aceptar explícitamente esa pérdida.

## Qué comprobar después

Antes de utilizar el presupuesto normal, abre Actual y verifica la cantidad y los nombres de las cuentas, categorías, varios movimientos, fechas, importes, saldos y presupuesto mensual. CI cubre la transición 26.10.0 → 26.11.0 con inventario sintético, actualizaciones parciales de categorías/grupos, transferencias on-budget/off-budget, divisiones y un fallo inyectado seguido por recuperación explícita. La matriz no se debe marcar como verificada hasta completar todos esos pasos. Esta comprobación no autoriza otras transiciones de versión no incluidas en la matriz.

Actual Budget, el adaptador, la API web, las dependencias de Node y Ollama/modelo son componentes distintos. Actualizar la imagen del servidor no actualiza automáticamente las dependencias npm ni el modelo local. Mantén los lockfiles y las versiones fijados y actualiza una pieza cada vez.

## Pendiente: digest de imagen y releases

- **Digest de la imagen (pendiente):** `scripts/update-policy.ts` solo acepta `actualbudget/actual-server:<mayor>.<menor>.<parche>`, por lo que `compose.yaml` fija solo el tag. Fijar `tag@sha256:…` exige ampliar `IMAGE_PATTERN` y registrar el digest verificado en `docs/update-compatibility.json`. Dependabot ignora `@actual-app/api` y no vigila la imagen: ambos se actualizan juntos con este procedimiento.
- **Flujo de release propuesto (no automatizado):** semver (`0.x` mientras no haya API estable); mover `[Unreleased]` del CHANGELOG a `[X.Y.Z] - fecha`; subir `version` en `package.json`; ejecutar `npm run validate`; crear el tag anotado `vX.Y.Z` y las notas desde el CHANGELOG. SBOM (`npm sbom --sbom-format cyclonedx`) y proveniencia quedan para un futuro workflow de release, solo bajo petición explícita.
