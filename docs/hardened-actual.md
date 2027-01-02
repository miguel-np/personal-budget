# Imagen de Actual con parches de seguridad

La compilación conserva el servidor Actual 26.12.0 de un digest oficial. Sustituye el entorno de ejecución Debian 12 por Alpine con Node.js 24 LTS y elimina npm, Yarn y BusyBox del entorno de ejecución. El código de Actual y sus módulos nativos proceden de la imagen oficial. Seis dependencias JavaScript se sustituyen por versiones fijas con correcciones de seguridad.

| Paquete | Versión incluida en la imagen oficial | Versión de reemplazo en la imagen aprobada |
|---|---:|---:|
| axios | 1.21.0 | 1.23.0 |
| cross-spawn | 7.0.6 | 7.1.2 |
| glob | 10.5.0 | 14.0.9 |
| minimatch | 10.2.5 | 11.0.27 |
| semver | 7.7.4 | 7.8.6 |
| tar | 7.5.22 | 8.2.1 |

El [Dockerfile](../infrastructure/actual/Dockerfile) fija ambas bases por digest. La instalación de cinco dependencias usa el [lockfile de los parches](../infrastructure/actual/package-lock.json), con integridad verificada y scripts de paquetes desactivados. Axios se obtiene como archivo de npm fijado por SHA-256, se extrae sin red ni scripts de instalación y reutiliza las dependencias compatibles de la imagen oficial. La imagen arranca con Node sin privilegios. El directorio de datos debe pertenecer al usuario de ejecución; un marcador local distingue un directorio ya inicializado con esta variante. No se convierte ni se corrige automáticamente un directorio anterior sin ese marcador. La configuración aprobada ejecuta Actual con el usuario local propietario del directorio privado, raíz de solo lectura y todas las capacidades retiradas. Separa los datos nuevos de los de instalaciones anteriores. El laboratorio de CI usa otro directorio desechable.

El reemplazo de tar 8.2.1 incorpora la corrección del [aviso GHSA-q375-c72j-q2hj](https://github.com/isaacs/node-tar/security/advisories/GHSA-q375-c72j-q2hj), relativo a la creación de archivos en Windows. El candidato conserva la obligación de escanear y verificar cada compilación antes de publicarla.

La imagen aprobada fija minimatch 11.0.27 y su dependencia @isaacs/nonrecursive-glob-match 1.1.13 para incorporar las correcciones de [GHSA-p9q2-3w37-w9wr](https://github.com/isaacs/minimatch/security/advisories/GHSA-p9q2-3w37-w9wr) y [GHSA-69rp-mmxg-f33g](https://github.com/isaacs/minimatch/security/advisories/GHSA-69rp-mmxg-f33g). El digest del 25 de diciembre permanece afectado y ya no se admite. El [inventario de identidad aprobado](../infrastructure/actual/approved-scan-packages.json) fija las versiones del nuevo artefacto publicado, por separado de la receta candidata. Ambos escaneos mantienen el rechazo de cualquier vulnerabilidad reportada. Cambiar el runtime requiere una nueva publicación y revisión de su digest, identidades y recuperación.

La receta candidata del laboratorio (#707) fija `glob` 15.0.21, `minimatch` 11.0.33, `@isaacs/nonrecursive-glob-match` 1.1.15 y `tar` 8.2.2 para abordar [GHSA-ph72-6qx5-m2gq](https://github.com/advisories/GHSA-ph72-6qx5-m2gq), [GHSA-w4g8-mp59-hhc3](https://github.com/advisories/GHSA-w4g8-mp59-hhc3) y [GHSA-h4px-73qx-fmc4](https://github.com/advisories/GHSA-h4px-73qx-fmc4). La resolución compartida del matcher evita copias duplicadas. Estos cambios no modifican las versiones de la imagen aprobada de la tabla: requieren los controles nativos, escaneo y una promoción independiente antes de ser aplicables a instalaciones.

## Construcción y aceptación

Desde la raíz del repositorio, con el Node.js y npm que exige el proyecto:

    npm run build:actual:hardened

El resultado local es `personal-budget-actual:26.12.0-hardened`, una etiqueta de laboratorio. Antes de arrancar la instancia sintética, CI exige que Trivy identifique la imagen exacta, su plataforma y los inventarios de Alpine y Node.js, y que reporte cero vulnerabilidades de cualquier severidad con una base de avisos vigente. No aplica la lista histórica de excepciones.

La validación de la variante endurecida usa compilaciones nativas Linux amd64 y arm64. La aceptación recupera copias cifradas únicamente sobre la misma imagen identificada; no arranca un servidor anterior como origen ni como destino. La evidencia de la imagen incluye el identificador de configuración, la plataforma, el manifiesto OCI y las capas verificadas. La publicación aprobada conserva el contenido de los archivos OCI verificados; la [política de runtime](../infrastructure/actual/approved-runtime.json) vincula el digest publicado, el commit de origen, los manifiestos y los identificadores por plataforma. Un archivo OCI de CI por sí solo no equivale a una publicación para usuarios. Un resultado sin alertas describe la imagen y la base de avisos de ese momento.

El [registro de publicación del 26 de diciembre de 2026](https://github.com/miguel-np/personal-budget/actions/runs/51930616118) acredita la distribución pública del nuevo digest aprobado y la lectura anónima del contenido publicado. En ambas plataformas se registraron cero vulnerabilidades reportadas en 13 paquetes Alpine y 296 paquetes Node.js con la base de avisos de esa fecha. La [publicación del 25 de diciembre](https://github.com/miguel-np/personal-budget/actions/runs/51776016821) queda como evidencia histórica, no como alternativa de instalación o restauración.

## Experimento histórico con Debian 13

Trivy 0.69.3 analizó la compilación Linux amd64 `sha256:48d66738c28d1f89c02f12f4ac24f41b16476d8a80ac278f69a8b9822bb59b58` el 18 de diciembre de 2026. La imagen oficial de la auditoría y el candidato se analizaron con sus paquetes de sistema y de Node.js visibles.

| Imagen | Críticas | Altas | Medias | Bajas | Sin clasificar |
|---|---:|---:|---:|---:|---:|
| Actual 26.12.0 oficial | 2 | 81 | 152 | 100 | 11 |
| Candidato con parches | 0 | 0 | 29 | 12 | 0 |

El prototipo Debian registró cero alertas en Node.js. Los 41 registros restantes corresponden a 20 identificadores en seis paquetes de Debian 13.8. Trivy no indica versiones con corrección para esos registros. El [inventario de Debian](hardened-actual-findings.csv) conserva el identificador, la versión y el estado de cada aviso.

El experimento registró el arranque sin privilegios y la comprobación de SQLite, sincronización, edición vinculada e importación con datos sintéticos. No se continúa esta variante ni se considera destino de instalación o recuperación.

## Candidato Alpine

Alpine usa musl y las extensiones nativas de SQLite, bcrypt y argon2 incluyen binarios para musl. Las alertas del primer ensayo en Alpine correspondían a BusyBox, su intérprete de comandos y ssl_client. El Dockerfile desinstala esos paquetes con apk y conserva los metadatos de los paquetes instalados. El entorno endurecido no necesita un intérprete de comandos en ejecución.

Para probar el cambio de plataforma localmente se reutilizó el directorio /app de la imagen parcheada anterior y se recompuso la etapa final. La CI vuelve a construir las etapas desde los digest y el archivo de Axios fijados, comprueba los resultados de Alpine y Node.js y ejecuta la restauración completa. El resultado local corresponde al artefacto de prueba.

El 19 de diciembre de 2026 Trivy 0.69.3 registró cero vulnerabilidades en los 13 paquetes del sistema Alpine 3.25.1 y en el análisis de paquetes Node.js de la imagen Linux amd64 `sha256:aa877e47b406d3fbb94f9fc964876a5d13dfe3f723e7ea8ae064b7dd001cc7dd`. Trivy avisó de que su tabla de fechas de fin de soporte aún no incluía Alpine 3.25. El escaneo anterior con la misma versión de Alpine había detectado doce registros de BusyBox. Pasaron el arranque, la sincronización de inventario, las ediciones vinculadas y la importación idempotente con datos sintéticos.

El parche de Axios 1.23.0 incorpora la corrección de [CVE-2026-144616](https://github.com/advisories/GHSA-26pv-57r2-4g6r). El aviso independiente [GHSA-5gxj-9r28-x6r4](https://github.com/axios/axios/security/advisories/GHSA-5gxj-9r28-x6r4) sigue sin una versión corregida publicada. El resultado histórico del escáner no certifica que desaparezcan todos los avisos posteriores. Las instalaciones anteriores no se convierten automáticamente; conserva sus datos y copias.

## Límite del candidato

La etiqueta local `personal-budget-actual:26.12.0-hardened` se reserva para construir y validar imágenes nuevas en laboratorio. No la configures en `.env` ni montes un volumen real sobre ella. El runtime de instalación utiliza únicamente la referencia publicada fijada por digest y sus identidades aprobadas.

La evidencia de recuperación sobre la misma imagen endurecida no acredita una migración de presupuestos anteriores ni una recuperación cruzada entre digests, aunque ambos indiquen Actual 26.12.0. Conserva tus datos y copias originales; no arranques una versión antigua u oficial como alternativa de recuperación. Sigue [Instalación](installation.md) y [Copias y restauración](backup-restore.md).

Para mantener la seguridad, revisa los avisos de Alpine y Node, fija los nuevos digest o versiones cuando proceda y valida el contenido exacto antes de publicarlo. Un resultado sin alertas refleja la base de avisos del momento; no es una garantía permanente.
