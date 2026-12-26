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

Los tests unitarios cubren checksum, rutas, tipos de archivo, formato versionado y whitelist del estado de aplicación. El backup genera un paquete cifrado autenticado AES-256-GCM con SHA-256 y manifiesto. El ensayo integral de CI restaura el volumen de Actual y los almacenes de Personal Budget usando datos sintéticos.

Para una aceptación manual adicional, utiliza un entorno desechable independiente, sin presupuestos personales ni contenedores existentes. El entorno debe tener su propio daemon Docker local en el contexto `default`. Prepara una instalación nueva siguiendo [Instalación](installation.md), sin modificar las rutas, la referencia o la plataforma aprobadas. Cierra la API antes de crear o restaurar la copia.

1. Inicia el servidor de Actual endurecido con `npm run actual:start` y crea el inventario sintético.
2. Cierra Personal Budget y crea una copia según [Copias y restauración](backup-restore.md).
3. Recupera la copia v4 únicamente sobre la misma imagen endurecida y plataforma aprobadas, mediante el procedimiento de restauración completa documentado.
4. Comprueba cuentas, categorías, movimientos y saldos con el inventario sintético.
5. Conserva el archivo cifrado, su clave y los directorios preservados hasta verificar el inventario.

No se admiten transiciones de una versión anterior ni cambios de imagen durante la recuperación.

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
2. Pulsa **Revisar cambio**. Comprueba que se anuncia la previsualización y que Actual no ha recibido escrituras.
3. Pulsa **Confirmar cambio** para abrir el diálogo.
4. Comprueba que el lector anuncia un diálogo de alerta, el título con el número de movimientos, la consecuencia completa y los nombres accesibles de **Cancelar** y **Cambiar categoría**.
5. Comprueba que el foco inicial está en **Cancelar**. Con Tab y Mayús+Tab, recorre ambos botones y verifica que el foco no escapa del diálogo.
6. Pulsa Escape. El diálogo debe cerrarse, no debe haber escrituras y el foco debe volver a **Confirmar cambio**.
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

Prepara exclusivamente una instalación endurecida nueva en un entorno desechable independiente, con su propio daemon Docker local en el contexto `default` y un presupuesto sintético. Sigue [Instalación](installation.md). No utilices el contenedor o el puerto de tu presupuesto habitual y no sustituyas la configuración aprobada.

~~~bash
npm run actual:start
npm run doctor
npm run actual:stop
npm run actual:start
npm run doctor
~~~

Con la API cerrada, comprueba que la parada y el inicio mantienen íntegro el presupuesto sintético. Los comandos verifican la identidad exacta y la configuración antes de iniciar o detener el contenedor. No recrees el contenedor ni elimines el directorio de datos.

Registra la referencia inmutable aprobada y la identidad de la plataforma, según [Actual endurecido](hardened-actual.md). La configuración esperada usa un usuario sin privilegios, raíz de solo lectura, todas las capacidades retiradas, `no-new-privileges`, 1 GiB de memoria, 2 CPU, 512 procesos y publicación solo en `127.0.0.1:5006`.

### 5.4. Logs, backup y actualización

Inspecciona localmente los logs recientes:

~~~bash
docker --context default logs --tail=200 personal-budget-actual
~~~

Comprueba que no aparecen contraseñas, tokens, claves, Sync IDs, IDs de presupuesto, nombres de cuentas, descripciones de movimientos, importes ni otros datos financieros. No adjuntes ni pegues logs completos. Si necesitas aportar evidencia, conserva solo fragmentos redactados y confirma que la redacción no deja secretos recuperables.

La CI verifica el arranque, la copia cifrada, el reinicio y la recuperación completa sobre la misma imagen endurecida aprobada en AMD64 y ARM64. No inicia una versión anterior como origen, alternativa o destino. Para repetir una recuperación manual, sigue exclusivamente [Copias y restauración](backup-restore.md) y [Actualizaciones seguras](safe-updates.md) en el entorno desechable; nunca sobre el presupuesto personal. No se admiten actualizaciones ni downgrades de runtime no aprobados.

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
| Backup, recuperación e inventario sintético | Pendiente |
| Incidencias y referencias a evidencias redactadas | Pendiente |

Aunque #196 figura cerrada, no des por completada la aceptación manual sin registrar los resultados observados. Los checks verdes de CI acreditan únicamente los escenarios sintéticos que ejecuta el workflow; no acreditan el lector de pantalla, el zoom real ni los logs de una instalación local. El registro de ejecución y la matriz vigente están en [la aceptación manual de #196](manual-acceptance-196.md).

## 6. Condiciones de cierre de las issues

- **#13:** CI verde y prueba live Ollama completada con modelo local identificado. ✅ Registrado: `qwen3:8b` vía Ollama loopback (mirrored networking WSL2), aceptación live y tool calling estructurado verificados el 25-oct-2026.
- **#14:** suite de protocolo verde y cliente MCP de escritorio elegido validado. ✅ Histórico: suite de protocolo + interop con el SDK MCP v1 contra API real. La interoperabilidad automatizada usa el SDK cliente MCP v2 (negociación legacy 2024-11-05) y una API sintética; la [referencia de versiones](version-baseline.md) identifica la versión vigente. La comprobación con un cliente de escritorio concreto queda como verificación opcional adicional del usuario.
- **#15:** chat contrastado contra resultados calculados; inyecciones de prompt probadas. La IA no puede escribir movimientos. Cualquier futuro flujo de escritura requiere propuesta revisable y confirmación explícita en código. ✅ Resumen, categorías y comparativa verificados end-to-end con datos sintéticos; inyección de escritura rechazada; cifras separadas de la narración en UI y API.
- **#16:** CI/escaneo verdes y flujo integrado contrastado contra un presupuesto sintético; documentar límites de los escaneos. ✅ Flujo completo (import con previsualización y commit, dashboard, comparativas de periodos) contra el presupuesto sintético; CORS, loopback y logs saneados verificados; límites de escaneos documentados en SECURITY.md.
- **#17:** backup y restore ejecutados en una instancia aislada; inventario antes/después idéntico. ✅ Ensayo histórico con inventario idéntico. La política vigente exige recuperar exclusivamente sobre la misma imagen endurecida aprobada; véase [Copias y restauración](backup-restore.md).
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

### Evidencia financiera por modelo

Configura uno o varios modelos ya instalados en Ollama y ejecuta la suite con datos sintéticos.

```bash
PERSONAL_BUDGET_RUN_OLLAMA_ACCEPTANCE=1 PERSONAL_BUDGET_EVALUATION_MODELS='qwen3:8b' npm run test:ollama:acceptance
```

Separa varios identificadores con comas. La evaluación usa la ruta de análisis del Asistente y comprueba por modelo el periodo, la cuenta, la divisa y la referencia a un gasto conocido. Para un periodo sin movimientos exige que la respuesta se abstenga de dar una cifra. Registra el resultado junto al modelo instalado y su versión.
