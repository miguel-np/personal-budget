# Imagen de Actual con parches de seguridad

La compilación conserva el servidor Actual 26.12.0 de un digest oficial. Sustituye el entorno de ejecución Debian 12 por Alpine con Node.js 24 LTS y elimina npm, Yarn y BusyBox del entorno de ejecución. El código de Actual y sus módulos nativos proceden de la imagen oficial. Seis dependencias JavaScript se sustituyen por versiones fijas con correcciones de seguridad.

| Paquete | Versión incluida en la imagen oficial | Versión de reemplazo |
|---|---:|---:|
| axios | 1.21.0 | 1.23.0 |
| cross-spawn | 7.0.6 | 7.1.2 |
| glob | 10.5.0 | 14.0.9 |
| minimatch | 10.2.5 | 11.0.18 |
| semver | 7.7.4 | 7.8.6 |
| tar | 7.5.22 | 8.2.1 |

El [Dockerfile](../infrastructure/actual/Dockerfile) fija ambas bases por digest. La instalación de cinco dependencias usa el [lockfile de los parches](../infrastructure/actual/package-lock.json), con integridad verificada y scripts de paquetes desactivados. Axios se obtiene como archivo de npm fijado por SHA-256, se extrae sin red ni scripts de instalación y reutiliza las dependencias compatibles de la imagen oficial. La imagen arranca con Node sin privilegios. El directorio de datos debe pertenecer al usuario de ejecución; un marcador local distingue un directorio ya inicializado con esta variante. No se convierte ni se corrige automáticamente un directorio anterior sin ese marcador. El Compose exclusivo de CI ejecuta el candidato con el usuario propietario de un directorio temporal, mantiene la raíz en modo de solo lectura y retira todas las capacidades. No usa el volumen de la instalación oficial.

El reemplazo de tar 8.2.1 incorpora la corrección del [aviso GHSA-q375-c72j-q2hj](https://github.com/isaacs/node-tar/security/advisories/GHSA-q375-c72j-q2hj), relativo a la creación de archivos en Windows. El candidato conserva la obligación de escanear y verificar cada compilación antes de publicarla.

## Construcción y aceptación

Desde la raíz del repositorio, con el Node.js y npm que exige el proyecto:

    npm run build:actual:hardened

El resultado local es `personal-budget-actual:26.12.0-hardened`, una etiqueta de laboratorio. Antes de arrancar la instancia sintética, CI exige que Trivy identifique la imagen exacta, su plataforma y los inventarios de Alpine y Node.js, y que reporte cero vulnerabilidades de cualquier severidad con una base de avisos vigente. No aplica la lista histórica de excepciones.

La validación de la variante endurecida usa compilaciones nativas Linux amd64 y arm64. La aceptación recupera copias cifradas únicamente sobre la misma imagen identificada; no arranca un servidor anterior como origen ni como destino. La evidencia de la imagen incluye el identificador de configuración, la plataforma, el manifiesto OCI y las capas verificadas. Un archivo OCI de CI no equivale a una publicación para usuarios. Un resultado sin alertas describe la imagen y la base de avisos de ese momento.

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

El parche de Axios 1.23.0 incorpora la corrección de [CVE-2026-144616](https://github.com/advisories/GHSA-26pv-57r2-4g6r). El aviso independiente [GHSA-5gxj-9r28-x6r4](https://github.com/axios/axios/security/advisories/GHSA-5gxj-9r28-x6r4) sigue sin una versión corregida publicada. El resultado histórico del escáner no certifica que desaparezcan todos los avisos posteriores. La imagen predeterminada de las instalaciones existentes no cambia en esta fase.

## Límite del candidato

Esta imagen solo se usa con datos sintéticos en CI. `personal-budget-actual:26.12.0-hardened` es una etiqueta local de construcción, no una publicación oficial ni un destino del actualizador. El escaneo y la restauración describen la compilación concreta que ejecutó CI. No verifican que otra compilación tenga el mismo contenido ni que intercambiarla con la imagen oficial conserve un presupuesto real.

No la configures en el `.env` de tu instalación ni montes un volumen real o reutilices una copia real. Antes de sustituir la configuración predeterminada debe existir una imagen publicada por digest inmutable, validada en cada plataforma admitida y vinculada a la evidencia de seguridad y recuperación. Esta etapa no modifica las instalaciones existentes.

La aceptación sintética de una recuperación sobre la misma imagen endurecida no acredita una migración de presupuestos anteriores ni una reversión a otra imagen. Conserva tus datos y copias originales; no arranques una versión antigua u oficial como alternativa de recuperación. Se documentará la ruta aprobada cuando se disponga del artefacto validado.

Para mantener el candidato de laboratorio, revisa los avisos de Alpine y Node, fija los nuevos digest o versiones y repite la aceptación aislada.
