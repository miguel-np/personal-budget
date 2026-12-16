# Plan de aceptación de P2

Esta guía separa lo que ejecuta la CI reproducible de las comprobaciones que requieren un runtime local. Ninguna prueba usa un presupuesto real.

## 1. CI reproducible

En una rama limpia, la validación estándar es:

```bash
npm ci
npm run lint
npm run typecheck
npm run test:coverage
npm run build
npm run audit
npm run audit:production
```

El workflow de GitHub añade un smoke test del contenedor Actual y un escaneo de secretos. La CI no descarga modelos de IA ni exige servicios remotos. Un smoke test del contenedor no verifica por sí solo la autenticación/sincronización del adaptador ni que una restauración recupere las cuentas.

## 2. Aceptación de Ollama con datos sintéticos

El test live es opt-in, para que la suite normal no dependa de un modelo, GPU ni Internet. En WSL2, arranca Ollama y selecciona un modelo que ya aparezca en `ollama list`. Después, desde la raíz del repositorio:

```bash
export PERSONAL_BUDGET_RUN_OLLAMA_ACCEPTANCE=1
export OLLAMA_BASE_URL=http://127.0.0.1:11434
export OLLAMA_MODEL='<nombre-exacto-de-ollama-list>'
npm run test:ollama:acceptance
```

El test usa únicamente categorías e importes inventados. Comprueba disponibilidad del modelo, una generación real y que la narración se devuelve sin cifras ni enlaces. No activa la IA en la aplicación ni envía datos financieros personales. No se debe marcar la aceptación live como completada hasta guardar el resultado del test y el nombre/versión del modelo probado.

## 3. Aceptación de MCP

La suite `services/mcp/tests/protocol.test.ts` lanza el servidor como subproceso y lo comunica mediante stdin/stdout con un cliente de prueba y una API sintética. Incluye inicialización, herramientas read-only, llamada válida, herramienta desconocida, argumentos inválidos, respuesta demasiado grande, timeout y rechazo de endpoints no loopback.

Para probarlo con un cliente de escritorio, configura el comando `node` apuntando a `services/mcp/server.mjs` en el checkout local. Define `PERSONAL_BUDGET_API_URL=http://127.0.0.1:3000`; no uses un endpoint público ni abras un listener de red para MCP. El timeout puede ajustarse entre 100 y 30000 ms mediante `PERSONAL_BUDGET_MCP_API_TIMEOUT_MS` (5000 ms por defecto). La prueba con un cliente de escritorio concreto sigue siendo manual.

## 4. Aceptación de backup y restore

Los tests unitarios cubren checksum, retención, rutas, tipos de archivo, formato versionado y whitelist del estado de aplicación. El backup genera un paquete cifrado autenticado AES-256-GCM con SHA-256 y manifiesto. El ensayo integral de CI restaura el volumen de Actual y los almacenes de Personal Budget usando datos sintéticos.

Para una aceptación manual adicional, prepara un checkout desechable y una instancia de Actual aislada, con volumen y puerto loopback propios y presupuesto sintético. Configura `COMPOSE_FILE`, `ACTUAL_SERVER_DATA_DIR`, `ACTUAL_DATA_DIR`, `BACKUP_DIR` y `BACKUP_ENCRYPTION_KEY_FILE` para rutas exclusivas de prueba. Detén la API local antes de crear/restaurar la copia. No ejecutes la prueba de roundtrip ni la restauración manual sobre tu único presupuesto personal.

1. Arranca la instancia aislada y anota el inventario de prueba.
2. Ejecuta `npm run backup:actual` y confirma que se crea el archivo y su `.sha256` con permisos restringidos.
3. Ejecuta `npm run restore:actual -- <ruta-de-la-copia>`.
4. Comprueba la UI de Actual y compara cuentas, categorías, movimientos y saldos con el inventario.
5. Registra resultado, versión de Actual, fecha y entorno de prueba. Conserva la copia previa hasta verificar todo el inventario.

El checksum demuestra integridad respecto al sidecar, no autenticidad ni cifrado. Cualquier copia fuera del dispositivo debe cifrarse con una clave almacenada por separado.

## 5. Aceptación manual post-merge (#196; consolida #201)

Esta aceptación completa los controles automatizados que no demuestran por sí solos la experiencia con tecnología asistiva ni el comportamiento de una instalación concreta de Windows + WSL2. Debe ejecutarse con un presupuesto de prueba y movimientos sintéticos en un entorno desechable. No se debe utilizar el presupuesto personal.

### 5.1. Diálogo de confirmación y tecnología asistiva

Antes de evaluar el diálogo, recorre los tres flujos solicitados por la issue usando solo Tab, Mayús+Tab, Enter y Espacio:

- **Movimientos:** navega por filtros, tabla, selección de un movimiento, editor y controles de previsualización. Comprueba que cada control tiene nombre accesible, que el foco es visible y que puedes salir del editor y de la tabla sin quedar atrapado.
- **Planificación:** recorre los campos agrupados como parámetros del escenario, cambia un valor sintético y ejecuta la simulación. Comprueba etiquetas, leyendas, foco visible y que el recorrido continúa tanto hacia delante como hacia atrás.
- **Importación:** carga un CSV sintético de una sola fila, recorre el selector de archivo y la asignación de columnas, y ejecuta la previsualización. Comprueba que abrir el mapeo o previsualizar no escribe movimientos. Confirma la importación solo en el Actual desechable y verifica que se crea exactamente el movimiento de prueba.

En esos flujos registra también los cuatro estados:

| Estado | Cómo provocarlo de forma segura | Comportamiento esperado |
|---|---|---|
| Vacío | Presupuesto sintético recién creado, sin movimientos o sugerencias | Explicación contextual y acción útil; no una región vacía o un cero que oculte la ausencia de datos |
| Carga | Recarga con limitación de red del navegador activada | Mensaje de carga breve y anunciado sin robar el foco |
| Error | Detén temporalmente el Actual desechable y vuelve a cargar; reinícialo al terminar | Mensaje de error anunciado, sin datos sensibles, y recuperación posible al restaurar el servicio |
| Éxito | Completa una sola categorización y, en el entorno desechable, una importación sintética | Resultado anunciado una vez y estado persistido comprobable en Actual |

No detengas el contenedor que utiliza el presupuesto habitual para provocar el estado de error. Restaura la conexión y comprueba la recuperación antes de continuar.

Registra sistema operativo, versión del navegador y versión del lector de pantalla. Usa NVDA con Firefox o Chrome; si hay un equipo macOS disponible, añade VoiceOver con Safari.

1. Abre **Movimientos**, selecciona un movimiento sintético y asigna una categoría distinta.
2. Pulsa **Previsualizar lote**. Comprueba que se anuncia la previsualización y que Actual no ha recibido escrituras.
3. Pulsa **Confirmar lote** para abrir el diálogo.
4. Comprueba que el lector anuncia un diálogo de alerta, el título con el número de movimientos, la consecuencia completa y los nombres accesibles de **Cancelar** y **Cambiar categoría**.
5. Comprueba que el foco inicial está en **Cancelar**. Con Tab y Mayús+Tab, recorre ambos botones y verifica que el foco no escapa del diálogo.
6. Pulsa Escape. El diálogo debe cerrarse, no debe haber escrituras y el foco debe volver a **Confirmar lote**.
7. Abre el diálogo de nuevo y cancela con el botón **Cancelar**. Debe producir el mismo resultado: cero escrituras y foco restaurado.
8. Repite la operación y confirma una sola vez. El lector debe anunciar el resultado en la región de estado; Actual debe reflejar exactamente un cambio.

No basta con que el texto sea visible: verifica el anuncio real del lector de pantalla, el orden del foco y que el fondo no sea operable mientras el diálogo modal está abierto. Registra cualquier anuncio omitido, duplicado o ambiguo.

### 5.2. Zoom y reflujo

Con el mismo presupuesto sintético, revisa el diálogo y el flujo de movimientos en viewport de 320 y 360 CSS px y con zoom real del navegador al 200 % y 400 %.

- El título, la descripción y ambos botones deben seguir disponibles y legibles.
- El diálogo puede desplazarse internamente si lo necesita, pero no debe cortar acciones ni ocultar el foco.
- No debe aparecer scroll horizontal de página para completar la tarea.
- Debe ser posible cancelar y confirmar usando solo teclado en cada escala.

El viewport reducido automatizado de Playwright es una regresión útil, pero no sustituye el zoom real del navegador.

### 5.3. Ciclo de vida y configuración efectiva de Actual

Ejecuta estos pasos únicamente en un checkout desechable, con un servidor Actual de prueba y un volumen creado para datos sintéticos. La guía de backup describe el aislamiento mediante `COMPOSE_FILE`, `ACTUAL_SERVER_DATA_DIR`, `ACTUAL_DATA_DIR`, `BACKUP_DIR` y `BACKUP_ENCRYPTION_KEY_FILE`. Comprueba primero que el contexto Docker y el puerto pertenecen al entorno de prueba, no a la instalación habitual.

~~~bash
docker compose config --quiet
docker compose up -d --wait --wait-timeout 120 actual
docker compose ps actual
curl --silent --show-error --fail --max-time 3 http://127.0.0.1:5006/ -o /dev/null
docker compose restart actual
~~~

Tras el reinicio, espera a que el healthcheck vuelva a `healthy` y comprueba de nuevo la URL loopback. A continuación:

~~~bash
docker compose stop --timeout 30 actual
docker compose ps --all actual
docker compose start actual
~~~

Espera otra vez a que el healthcheck esté `healthy`, comprueba la URL y verifica en Actual que el presupuesto sintético permanece intacto. No uses `docker compose down -v` ni elimines el directorio de datos.

Registra la referencia configurada, el ID inmutable de la imagen y los digests publicados por el registro, si están disponibles:

~~~bash
docker inspect personal-budget-actual --format 'configured_image={{.Config.Image}} image_id={{.Image}} repo_digests={{json .RepoDigests}}'
docker inspect personal-budget-actual --format 'status={{.State.Status}} health={{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}'
docker inspect personal-budget-actual --format 'memory_bytes={{.HostConfig.Memory}} nano_cpus={{.HostConfig.NanoCpus}} pids_limit={{.HostConfig.PidsLimit}} cap_drop={{json .HostConfig.CapDrop}} cap_add={{json .HostConfig.CapAdd}} security_opt={{json .HostConfig.SecurityOpt}} port_bindings={{json .HostConfig.PortBindings}}'
docker inspect personal-budget-actual --format 'image_user={{if .Config.User}}{{.Config.User}}{{else}}root (default image user){{end}} readonly_rootfs={{.HostConfig.ReadonlyRootfs}}'
~~~

Con la configuración Compose actual, los valores esperados son 1 GiB de memoria, 2 CPU, 512 procesos, `CapDrop=ALL`, `CapAdd=DAC_OVERRIDE`, `no-new-privileges` y publicación solo en `127.0.0.1:5006`. Un `Config.User` vacío representa el usuario predeterminado de la imagen (root); `ReadonlyRootfs=false` indica que el filesystem raíz no es de solo lectura.

**No actives `user:` ni `read_only:` en esta aceptación.** La imagen actual y sus rutas de escritura no han sido verificadas con esas opciones; su compatibilidad requiere una prueba de aislamiento independiente y una issue aprobada. Registra el resultado como limitación, no como conformidad de hardening.

### 5.4. Logs, backup y actualización

Inspecciona localmente los logs recientes:

~~~bash
docker compose logs --no-color --tail=200 actual
~~~

Comprueba que no aparecen contraseñas, tokens, claves, Sync IDs, IDs de presupuesto, nombres de cuentas, descripciones de movimientos, importes ni otros datos financieros. No adjuntes ni pegues logs completos. Si necesitas aportar evidencia, conserva solo fragmentos redactados y confirma que la redacción no deja secretos recuperables.

La CI ya ejecuta la aceptación sintética de backup/restore y actualización de Actual: restaura el volumen y el estado inventariado, reinicia el contenedor sin borrar el volumen, actualiza la versión probada, verifica el inventario y contempla recuperación explícita tras fallo. Para repetir ese ciclo manualmente, utiliza un Docker daemon/contexto independiente y un checkout desechable. El script de roundtrip puede destruir `.local/actual-server-data` y los almacenes inventariados; nunca lo ejecutes sobre el checkout o servidor que contenga tu presupuesto personal. Sigue además [Actualizaciones seguras](safe-updates.md) y [Backup y restauración](backup-restore.md); no improvises un downgrade ni una restauración sobre datos activos.

### 5.5. Registro de evidencias

| Campo | Resultado |
|---|---|
| Fecha y operador | Pendiente |
| Sistema operativo / WSL2 | Pendiente |
| Navegador y versión | Pendiente |
| Lector de pantalla y versión | Pendiente |
| Viewport y zoom real | Pendiente |
| Imagen configurada / ID / digest | Pendiente |
| Healthcheck, reinicio y parada | Pendiente |
| Límites, capacidades y binding loopback | Pendiente |
| Usuario efectivo / filesystem read-only | Pendiente |
| Logs revisados y resultado de privacidad | Pendiente |
| Backup, actualización e inventario sintético | Pendiente |
| Incidencias y referencias a evidencias redactadas | Pendiente |

Aunque #196 figura cerrada, no des por completada la aceptación manual sin registrar los resultados observados. Los checks verdes de CI acreditan únicamente los escenarios sintéticos que ejecuta el workflow; no acreditan el lector de pantalla, el zoom real ni los logs de una instalación local. El registro de ejecución y la matriz vigente están en [la aceptación manual de #196](manual-acceptance-196.md).

## 6. Condiciones de cierre de las issues

- **#13:** CI verde y prueba live Ollama completada con modelo local identificado. ✅ Registrado: `qwen3:8b` vía Ollama loopback (mirrored networking WSL2), aceptación live y tool calling estructurado verificados el 25-oct-2026.
- **#14:** suite de protocolo verde y cliente MCP de escritorio elegido validado. ✅ Histórico: suite de protocolo + interop con el SDK MCP v1 contra API real. La suite automatizada actual migra a `@modelcontextprotocol/client` 2.4.0 (SDK v2, handshake legacy 2024-11-05) y usa API sintética; la comprobación con un cliente de escritorio concreto queda como verificación opcional adicional del usuario.
- **#15:** chat contrastado contra resultados calculados; inyecciones de prompt probadas. La IA no puede escribir movimientos. Cualquier futuro flujo de escritura requiere propuesta revisable y confirmación explícita en código. ✅ Resumen, categorías y comparativa verificados end-to-end con datos sintéticos; inyección de escritura rechazada; cifras separadas de la narración en UI y API.
- **#16:** CI/escaneo verdes y flujo integrado contrastado contra un presupuesto sintético; documentar límites de los escaneos. ✅ Flujo completo (import con previsualización y commit, dashboard, comparativas de periodos) contra el presupuesto sintético; CORS, loopback y logs saneados verificados; límites de escaneos documentados en SECURITY.md.
- **#17:** backup y restore ejecutados en una instancia aislada; inventario antes/después idéntico. ✅ Ensayo registrado en docs/backup-restore.md: RESTORE_OK con inventario idéntico tras destruir datos y contenedor.
- **#28:** paginación eficiente de movimientos con ventanas mensuales, límite de 100.000 presentados, selección acotada y desempate por ID. ✅ Benchmark reproducible en `services/api/tests/app.test.ts` con datasets repartido/mes denso/multi-cuenta, pico de heap muestreado durante la petición (PR #63, integrada), techos de regresión fijos (mediana < 3 s, heap < 128 MiB) y recorrido completo de páginas sin omisiones ni duplicados con fechas/importes idénticos, splits y filtros. Evaluación de ActualQL y efectos de cambios concurrentes registrados en docs/transactions-and-imports.md.
- **#223:** cierre sujeto a las pruebas deterministas de comercio nuevo, gasto atípico, cargos pequeños repetidos, duplicados, reembolsos, transferencias y divisas; prueba API de revisión persistente/reversible y E2E de clasificación, historial, no escritura financiera y apertura de los movimientos exactos. La documentación debe mantener explícito que son señales de revisión, no fraude confirmado, y que no se analizan autorizaciones en tiempo real.

No cerrar una issue solo por tener pruebas unitarias o un workflow verde si su criterio exige una prueba live o manual. La aceptación sintética de #64 en CI no completa #31: Windows nativo y una distribución WSL2 son entornos diferentes; el último necesita una ejecución manual documentada.


## 7. Aceptación live local de búsqueda web (#106)

Esta comprobación es manual, opt-in y no se ejecuta desde un runner hospedado. Requiere una API configurada con `AI_ENABLED=true`, `WEB_SEARCH_ENABLED=true`, Ollama local y SearXNG. El backend permanece en `127.0.0.1`; no se publica, no se usa túnel y no se configuran secrets de URL o bearer token en GitHub.

Ejecuta:

```bash
npm run acceptance:web-search
```

El destino predeterminado es `http://127.0.0.1:3000`. La variable opcional `PERSONAL_BUDGET_LOCAL_ACCEPTANCE_API_ORIGIN` solo admite `http://127.0.0.1:PUERTO` con puerto explícito. El script usa consultas sintéticas públicas fijas, separadas por más de diez segundos para respetar el rate limit. Recorre el inventario exacto de hosts oficiales, filtros positivos y negativos, extracción documental y metadatos. Los informes sanitizados se escriben en `.local/acceptance/`, con permisos restrictivos y excluidos de Git.

La ejecución debe repetirse de forma controlada con SearXNG no disponible y con un host/documento oficial inaccesible; ambos escenarios deben terminar como resultados parciales/no aceptados, sin ampliar la allowlist. No adjuntes datos del presupuesto ni introduzcas consultas personales.

La [variante aislada](web-search.md#aceptación-con-una-api-aislada) añade comprobaciones de las peticiones salientes y de los logs de la API en memoria sin configurar un presupuesto. Para cerrar la aceptación, inspecciona los parámetros reales de las peticiones salientes y los logs locales de API y SearXNG, confirmando que contienen únicamente la consulta pública aprobada y metadatos operativos. Hasta documentar esa comprobación, `privacy.status` y la aceptación global permanecen pendientes. La CI ejecuta exclusivamente las pruebas deterministas de loopback y coherencia entre los hosts de aceptación y la allowlist; no intenta conectarse a servicios reales.
