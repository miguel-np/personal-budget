# Auditoría de Personal Budget

**Informe histórico, no una descripción operativa vigente.** Los hallazgos y recomendaciones describen el commit auditado y el estado de las correcciones registrado en esa fecha. Las referencias a imágenes oficiales, variantes antiguas, migraciones y resultados de seguridad no constituyen una aprobación de uso actual. Consulta la [política vigente](docs/safe-updates.md) y [la imagen endurecida](docs/hardened-actual.md).

**18 de diciembre de 2026 · Rama work · Revisión 67d22e16afd39a5914af5a32dc19fe674dac4714**

## Dictamen

Mantener el uso en un equipo personal de confianza y la escucha exclusiva en loopback. Antes de admitir usuarios con distintos niveles de confianza, exigir autenticación y aislamiento. Antes de la próxima entrega, revisar las 43 alertas altas distintas de Actual 26.12.0 y documentar la aplicabilidad de las dos críticas. Independizar el análisis de secretos en CI.

Las prioridades reflejan impacto y condiciones de uso. No son puntuaciones CVSS. La revisión combina lectura selectiva del código, configuración y documentación con controles automatizados locales. No se utilizaron presupuestos personales ni se modificaron servicios desplegados.

## Hallazgos y criterios de cierre

### Prioridad inmediata · Alertas en las imágenes de Actual

Trivy 0.69.3, con base actualizada el 18 de diciembre de 2026 a las 19:11 UTC, analizó copias estáticas Linux amd64 de actualbudget/actual-server. El análisis abarca paquetes de Debian y dependencias incluidas en cada contenedor, fuera del alcance del lockfile de Personal Budget.

| Versión | Registros | ID distintos | Críticos | Altos | Medios | Bajos | Sin clasificar | Altos con versión correctora indicada |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 26.10.0 | 400 | 235 | 6 | 102 | 178 | 101 | 13 | 93 |
| 26.11.0 | 350 | 191 | 2 | 83 | 154 | 100 | 11 | 74 |
| 26.12.0 | 346 | 187 | 2 | 81 | 152 | 100 | 11 | 72 |

Las columnas por gravedad cuentan registros por paquete y ubicación. En 26.12.0, las 81 altas representan 43 identificadores distintos. De esos registros, 44 proceden de 22 avisos de tar repetidos en la aplicación y en npm. Revisar primero el uso de tar en la aplicación, las correcciones de Debian y las dependencias de red. El [inventario CSV](docs/auditoria-imagenes.csv) recoge los 1.096 registros, sus rutas y las versiones correctoras que indica el escáner.

**Aplicabilidad de las críticas en la versión objetivo**

- [CVE-2026-137199](https://avd.aquasec.com/nvd/cve-2026-137199) afecta a cross-spawn 7.0.6. El aviso describe archivos por lotes de Windows. La imagen analizada usa Linux, por lo que esa condición no se cumple.
- [CVE-2023-45853](https://security-tracker.debian.org/tracker/CVE-2023-45853) aparece asociada a zlib1g, con estado will_not_fix. La función señalada pertenece a MiniZip. La inspección de las capas no encontró archivos con minizip en el nombre ni la cadena zipOpenNewFileInZip4_6 en libz.so.1.2.13. La aplicabilidad parece baja y requiere confirmación del proveedor antes de excluir el aviso.

No se demostró explotación. Solicitar una imagen corregida al proveedor, revisar los avisos por componente y plataforma y volver a escanear antes de promoverla. Para cada excepción exigir justificación, responsable y fecha de revisión. Priorizar la eliminación de alertas aplicables altas o críticas con parche disponible sin saltarse las pruebas de migración.

**Digest observados en el registro durante la revisión**

~~~
26.10.0 sha256:24645e971da6bb1a1f953d6859e307a0b29be1e8b4130a35b3220c209b5b860c
26.11.0 sha256:06cf186569cf58d93e12659ff1a517b65b5b0ebee7050a3991d4bd8a1d398da6
26.12.0 sha256:8d54b6672b0f006b24280899baa16feb84f68b4e79b14040aaaed4227ebe3316
~~~

Para reproducir el análisis, obtener cada referencia por digest y ejecutar `trivy image --scanners vuln --format json --input imagen.tar` sobre la copia exportada. La primera imagen se exportó con Docker. Por límites de espacio del motor, las otras dos se reconstruyeron desde los manifiestos del registro comprobando el SHA-256 de las capas. La base de avisos cambia con el tiempo.

### 1. La API confía en los procesos locales

**Prioridad alta en equipos compartidos, riesgo aceptado por diseño en uso personal.** La API restringe la escucha y valida Host, Origin, Referer y Fetch Metadata. Estos controles reducen el riesgo desde el navegador. Un cliente local puede operar sin acreditar la identidad del usuario. En un equipo compartido, otro proceso con acceso a la interfaz local podría leer o modificar información financiera. La política reconoce este límite en SECURITY.md, líneas 73–80. Véanse services/api/src/config.ts, líneas 107–117, y la función validateRequestBoundary de services/api/src/request-boundary.ts.

Mantener el servicio aislado de otros usuarios y evitar proxies o reenvíos de puertos. Si se amplía el modelo de uso, exigir credenciales por sesión para lecturas y escrituras, adaptar MCP y automatizaciones y comprobar con datos sintéticos que los clientes sin autorización no acceden al presupuesto.

### 2. Un fallo de npm puede impedir la detección de secretos

**Prioridad media.** En .github/workflows/security.yml, líneas 36–39, la auditoría general y la de producción están encadenadas con `&&`. Gitleaks es un paso posterior del mismo trabajo y depende del éxito previo. Una alerta moderada o un fallo de conectividad puede omitir tanto la segunda auditoría como el análisis de secretos. La ejecución global quedaría en rojo, pero faltaría evidencia independiente, incluso en la revisión semanal.

Separar Gitleaks en un trabajo propio y ejecutar ambos análisis npm de forma independiente. Conservar el bloqueo por fallo. Verificar en CI que un fallo simulado de la auditoría general deja disponibles los otros dos resultados.

### 3. La imagen de Actual depende de etiquetas mutables

**Prioridad media.** compose.yaml, líneas 2–5, usa por defecto 26.10.0. La guía de instalación, líneas 71–110, documenta las transiciones a 26.11.0 y 26.12.0. La diferencia es deliberada. Las etiquetas por sí solas no garantizan que dos instalaciones descarguen el mismo contenido. Los flujos de CI revisados no incluyen un escaneo de CVE del sistema operativo y los paquetes de la imagen. Dependabot excluye la actualización automática de Actual para preservar la migración segura.

Registrar los digest verificados para origen, intermedia y destino. Usar las referencias completas en instalación y CI, analizar cada imagen por digest y guardar el resultado asociado a la versión. Validar las dos transiciones, la copia y la restauración con datos sintéticos. Conservar el orden de actualización de docs/safe-updates.md.

### 4. Actual conserva permisos elevados

**Prioridad media condicionada a un compromiso del contenedor.** compose.yaml, líneas 8–24, documenta ejecución como root con DAC_OVERRIDE y acceso de escritura al directorio de datos. Esa capacidad permite omitir controles ordinarios de permisos sobre los archivos accesibles. El montaje limita el ámbito y existen controles compensatorios como no-new-privileges, retirada del resto de capacidades y límites de memoria, CPU y procesos.

Probar un UID sin privilegios con un volumen de propietario compatible. Evaluar el sistema raíz de solo lectura y rutas temporales explícitas. Retirar la capacidad tras validar inicio, escritura, reinicio, copia y restauración en Linux y WSL2. El propio Compose documenta errores de permisos al retirarla sin preparar el volumen.

### 5. Documentación incompleta y comentario obsoleto

**Prioridad baja.** El comentario de compose.yaml atribuye la falta de digest a una restricción que ya no existe. scripts/update-policy.ts, líneas 8–25, y docs/safe-updates.md, líneas 7–14, admiten SHA-256 opcional. Corregir el comentario y explicar quién verifica y actualiza cada digest.

De 54 documentos Markdown bajo docs, tres rutas no aparecen explícitamente en DOCUMENTATION_INVENTORY.md.

- docs/decisions/0005-ai-workspace-privacy.md
- docs/decisions/adr-issue-229-budget-state-partitioning.md
- docs/manual-acceptance-196.md

Añadir las rutas y comparar el inventario con los documentos versionados en CI. Incluir la matriz de aceptación facilita localizar la evidencia aún pendiente de privacidad y consentimiento de SearXNG, detallada en sus líneas 35–43. Mantener la búsqueda desactivada hasta verificar esos controles si se requiere esa integración.

## Controles comprobados

- Docker Compose valida la configuración y publica Actual en 127.0.0.1:5006. La comprobación de configuración no acredita la salud del servicio.
- scripts/backup-encryption.ts genera una clave aleatoria separada y aplica AES-256-GCM. Varios almacenes financieros crean directorios con modo 0700 y archivos con modo 0600. No se inspeccionaron permisos de datos personales reales.
- La búsqueda web queda desactivada por defecto en services/api/src/config.ts, línea 133. Los flujos de GitHub fijan acciones por SHA y contemplan CodeQL y pruebas de restauración sintética.

## Evidencia reproducible

| Comprobación | Resultado local |
|---|---|
| npm run audit y npm run audit:production | 0 vulnerabilidades conocidas reportadas en ambos análisis con npm 12.2.3 |
| Gitleaks 8.28.0 con la imagen fijada en security.yml, detect --redact sin rango | 414 commits analizados, coincidentes con los commits sin fusión de HEAD. Cero detecciones |
| npm run quality:repo con QUALITY_BASE_SHA apuntando a HEAD~1 | Documentación, arquitectura, mantenibilidad y complejidad superadas |
| npm run quality:repo:test | 16 de 16 superadas |
| Enlaces Markdown en raíz y docs | 245 referencias locales comprobadas en 61 archivos. Todos los destinos existen. No se validaron anclas ni enlaces externos |
| docker compose config --quiet | Correcto |
| npm run build | Correcto con Node 26.15.1 |
| npm run check con Node 26.15.0 | 52 pruebas de scripts, lint y tipos correctos. Falló la comprobación de la versión mínima en services/api/tests/node-runtime.test.ts:9 |
| npm run test:coverage con Node 26.15.1 | 1.079 pruebas superadas y 7 omitidas. Cobertura de sentencias 87,83 %, ramas 79,78 %, funciones 92,70 % y líneas 91,89 % |

La versión requerida se instaló en un directorio temporal separado del proyecto. Se repitió la suite Vitest completa con ella. Los porcentajes se refieren al alcance instrumentado de vitest.config.ts. La revisión local no incluyó CodeQL, E2E, restauración real, ejecución de las imágenes de Actual ni integraciones externas de IA. Los resultados históricos de SECURITY.md corresponden a otra revisión.


## Correcciones aplicadas

- La configuración de instalaciones nuevas, la CI y los destinos del actualizador usan referencias oficiales fijadas por digest. La configuración de Compose mantiene el comportamiento de arranque y del volumen en instalaciones existentes. Trivy comprueba la imagen y la plataforma de los informes y bloquea alertas altas o críticas nuevas con corrección disponible.
- El candidato aislado de CI usa el UID y GID del volumen sintético, retira las capacidades y mantiene el sistema raíz de solo lectura. No se aplica esa configuración al volumen habitual ni se cambian permisos automáticamente.
- El frontend y la API admiten una credencial por instalación. MagicDNS exige configurarla. El MCP local envía el token por Bearer cuando el cliente se lo proporciona.
- npm y Gitleaks se ejecutan por separado y el check requerido agrega sus resultados. El inventario documental se verifica en CI.

Las alertas ya registradas en las imágenes oficiales siguen abiertas. Durante la corrección, el digest publicado como `latest` coincidía con 26.12.0 y el registro devolvía 404 para 26.12.1 y 26.12.2. La CI conserva sus informes y bloquea regresiones sobre la referencia de esta auditoría. Sustituir las imágenes revisadas requiere una publicación corregida y repetir la aceptación de actualización y recuperación.

### Verificación de las correcciones

Pasaron `npm run check` con 1.081 pruebas y 7 omitidas, la compilación, el ciclo de arranque y cierre, y la prueba con credenciales en el runtime compilado. Trivy volvió a analizar 26.12.0 por digest y el control de CI identificó una alerta nueva simulada. Actual 26.12.0 conservó el acceso a un usuario sintético tras reiniciar con UID 1000, sistema raíz de solo lectura y capacidades retiradas.

En el ensayo aislado de Docker rootless, la copia cifrada se verificó. La restauración no pudo abrir el volumen privado porque el motor y el proceso de restauración usaban cuentas distintas; se recuperó el estado anterior. La comprobación del candidato en CI usa un volumen sintético y no valida esa configuración rootless ni la migración de un volumen real.

### Imagen derivada con parches

Se construyó y escaneó un [candidato con parches de Actual 26.12.0](docs/hardened-actual.md). Redujo 346 registros a 41, con cero alertas críticas, altas o de Node.js. El prototipo Debian conserva 20 identificadores con severidad media o baja en bibliotecas de Debian y sin versión correctora indicada por Trivy. El workflow exige cero alertas para aprobarlo. Las imágenes oficiales permanecen en la ruta estable.

El 19 de diciembre se probó una variante de Alpine 3.25.1. Tras desinstalar BusyBox, Trivy reportó cero alertas del sistema y de Node.js en el artefacto local. La [ficha del candidato](docs/hardened-actual.md) detalla el alcance del ensayo y la aceptación pendiente en CI.
