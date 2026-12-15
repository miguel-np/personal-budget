# Changelog

Este documento conserva el historial de cambios del producto. El estado de issues, el roadmap y las limitaciones de aceptación se mantienen en [GitHub Issues](https://github.com/miguel-np/personal-budget/issues), [Estado de implementación](docs/implementation-status.md) y [Roadmap](docs/roadmap.md), no aquí.

## [Unreleased]

### Added
- El Asistente revisa ajustes presupuestarios respaldados por el historial y compara el ahorro mensual al simular una reducción editable, sin guardar cambios.
- Cargos únicos capitalizados en el planificador de deudas, con desglose por mes y deuda y exportación CSV/Excel.
- Pasarela interna de estadísticas oficiales con series de IPC de INE y trazabilidad. Queda desactivada hasta que un consumidor la habilite.
- Constructor de contexto de privacidad con herencia de confidencialidad, conservación de confianza y linaje de procedencia; Privacy Gateway con autorización explícita de egress remoto y control antes de la transmisión.

- Privacy Gateway en `services/api`: clasificación de confidencialidad/confianza/procedencia, bloqueo de secretos y control previo a inferencias locales y salidas remotas. No anonimiza ni habilita datos financieros en cloud.
- Contrato común de proveedores de IA y registro sin proveedor predeterminado; los flujos locales de asistente, planificación, clasificación, inteligencia e investigación se despachan mediante operaciones tipadas del registro con allowlist por tarea. OpenAI sigue limitado a preguntas públicas/sintéticas confirmadas. Las capacidades avanzadas siguen sin verificarse y no se anuncian como disponibles.
- Planificador determinista de deudas (#239): registro manual local, comparación de bola de nieve, avalancha e híbrida, calendario con intereses y principal, divisas separadas y simulaciones sin escrituras en Actual.
- Análisis local de pequeños gastos y recurrencias (#222): agrupación por beneficiario, cuenta, categoría y divisa nativa; tendencias por periodo, posibles reembolsos, candidatos de cadencia explicables y navegación a movimientos fuente, sin escrituras en Actual.
- Exportación local de calendarios de amortización (#252): CSV por estrategia seleccionada y libro Excel con resumen, calendario, resultados por deuda, supuestos y advertencias.
- Cambios programados de APR en el planificador (#254): calendario mensual de tipos nominales introducidos manualmente, migración de planificación v2 a v3 y exportación del APR aplicado por deuda.
- Configuración inicial guiada: presupuesto activo en modo informativo, ámbito de cuentas, divisa de análisis y ventana histórica configurable; cobertura observada con límites explícitos, estado de sincronización local de Actual diferenciado de bank sync y ausencia declarada de historial global de importaciones.
- Se define la experiencia de producto de Personal Budget como acompañante financiero: recorridos de usuario, navegación por objetivos, naturaleza de los datos, certeza y prioridad separadas, estados de cobertura, privacidad de IA/MCP, automatización segura y métricas de comprensión. La especificación diferencia capacidades existentes de trabajo futuro.

### Changed
- Puesta en marcha más clara y adaptable, con elección expresa cuando hay varios presupuestos.
- Las confirmaciones de OpenAI y búsqueda web muestran el texto, el destino y el alcance del envío antes de compartirlo.
- Se refresca el snapshot de implementación con las versiones, capacidades y evidencias CI/Security del 8-dic-2026; el README describe los siete workspaces y el validador de repositorio comprueba anclas Markdown locales y sincronización de versiones críticas.
- Se actualiza el runtime de desarrollo y CI a Node.js 26.14.0 LTS con npm CLI 12.2.3; se sincronizan `packageManager`, `engines`, el diagnóstico local, la política `allowScripts`, las pruebas y la documentación de instalación.
- Actual Budget server y `@actual-app/api` pasan conjuntamente a 26.12.0; la transición 26.11.0 → 26.12.0 supera la aceptación de CI con un presupuesto sintético aislado.
- Las pruebas de interoperabilidad MCP migran del SDK monolítico v1 al cliente oficial `@modelcontextprotocol/client` 2.4.0; el servidor conserva el protocolo 2024-11-05 y el modo legacy.

### Fixed
- El planificador de deudas utiliza el estado del presupuesto activo en cada petición.
- CSV/OFX: parser CSV con UTF-8 estricto y límites de bytes, filas, columnas y celdas; identidad CSV SHA-256 estable por cuenta/operación; diagnóstico de filas inválidas y duplicados con decisión explícita; rechazo de identidades de origen incompatibles y campos OFX singleton repetidos.
- Importaciones: preconciliación AQL por cuenta e imported_id, no-op para operaciones ya persistidas, actualización verificada de movimientos existentes y bloqueo ante colisiones; conservar conteos parciales, distinguir fallos rechazados/parciales/inciertos, bloquear reenvíos directos tras escrituras parciales o con respuesta perdida y exigir nueva previsualización más revisión manual. Lecturas asíncronas y previsualizaciones obsoletas quedan invalidadas al cambiar el origen o su configuración.
- La planificación descuenta los reembolsos categorizados como gasto y mantiene sin clasificar los abonos positivos sin categoría.
- El patrimonio utiliza la divisa manual de una cuenta cuando Actual no proporciona una divisa nativa válida, sin desplazar una divisa nativa válida.
- El desglose de patrimonio deja de publicar el subtotal neto de Actual cuando la cobertura de sus cuentas incluidas es incompleta.
- Se actualiza la dependencia transitiva de desarrollo `cross-spawn` a 7.1.2 para corregir avisos críticos/altos de inyección de comandos y argumentos en Windows.
- Se actualiza el override y la resolución de desarrollo `minimatch` a 11.0.10 para corregir GHSA-3924-r96c-gp9w, manteniendo sincronizados `package.json` y `package-lock.json`.

### Added
- Admisión global de capacidad para la API: límite configurable por proceso, rechazo `503 API_OVERLOADED` sin cola, plazas liberadas al terminar el trabajo o al abortar cuerpos incompletos y exclusión de `/health` y `/ready`; se controla también la desconexión del cliente sin liberar capacidad mientras el controlador sigue trabajando. No equivale a autenticación ni a rate limiting por cliente.
- Servidor MCP v0.3.0: acceso financiero denegado por defecto, concesiones explícitas por herramienta y prompts filtrados por permisos; la conexión stdio no garantiza que el cliente/modelo no reenvíe datos a un proveedor remoto.
- Servidor MCP v0.2.0: cinco herramientas de lectura (`get_financial_findings`, `get_budget_alerts`, `get_budget_improvement_context`, `project_cash_flow`, `get_net_worth_summary`; 12 en total) y cinco prompts (`monthly_financial_review`, `budget_coaching`, `cash_flow_review`, `recurring_payment_audit`, `wealth_review`). Siguen siendo de consulta o simulación no persistente; ver [MCP](docs/mcp.md).
- Seis Skills del proyecto en `.agents/skills/` (`personal-finance-review`, `budget-coach`, `cash-flow-review`, `recurring-payment-audit`, `wealth-review`, `tax-research`), documentadas en [Workflows y Skills de IA](docs/ai-workflows.md). No se cargan en el chat Ollama integrado.
- Auditoría focalizada de dependencias, secretos, SSRF, XSS y CSRF; CSP adicional para los documentos HTML locales de impresión.
- Comando `npm run dev` para iniciar API y frontend en paralelo, con cierre coordinado de procesos y pruebas multiplataforma del supervisor.
- Comandos `npm run check`, `npm run validate` y `npm run setup:e2e` para simplificar la validación local y la preparación de Playwright.
- Política explícita de alcance y criterios de entrada/salida para nuevas capacidades.
- Presupuestos de tamaño y plan incremental de modularización para los módulos de API y web.
- Plantillas estructuradas de issues y PR, y declaración de CODEOWNERS.
- Evidencia fechada de CI, cobertura y auditorías de seguridad; política de contribución con comandos reales y uso de correo GitHub noreply.
- Escenario financiero sintético compartido entre la suite de conformidad de proveedores y el contrato HTTP de informes; regresiones de reembolsos, conversiones fechadas, divisa desconocida y límites de año.

### Changed
- Se extraen las cuatro rutas HTTP del asistente local a un plugin Fastify con dependencias tipadas, preservando los contratos, la CSP del API y los límites de privacidad existentes.
- Se actualizan las dependencias de desarrollo del grupo patch/minor: tipos de Node/React, Vitest y cobertura, ESLint, TypeScript ESLint y Vite.
- Se alinean operación y troubleshooting con el arranque conjunto `npm run dev` y se completa el recorrido documentado de `check`, preparación E2E y `validate`.
- Se reorganizan las guías para principiantes, se documentan las doce secciones de la interfaz y se añade un glosario; se corrigen referencias de instalación, puertos, versiones y aceptación.
- El runtime de desarrollo, CI y diagnóstico pasa a Node.js 26.13.1 Active LTS con npm 11.20.0; se actualizan los tipos de Node y los requisitos de instalación.
- Actual Budget server y `@actual-app/api` pasan conjuntamente a 26.11.0, con aceptación sintética de integridad financiera y recuperación.
- Se actualizan Vitest y `@vitest/coverage-v8` a 5.1.2 y Playwright Test a 1.65.1; se alinea el árbol transitivo del runner y del proveedor de cobertura.
- Se actualiza ESLint a 10.16.0, `typescript-eslint` a 8.74.0, `@eslint/config-array` a 0.23.6 y `minimatch` a 11.0.10, alineando el matcher transitivo con los requisitos de la release y las correcciones de seguridad publicadas.
- Se corrigen la baseline de versiones y la documentación de MCP (catálogo de 12 herramientas, límites y estado de validación) y se completan índice e inventario documental.
- El README y el roadmap dejan de duplicar el estado operativo de GitHub.
- Reorganizada la documentación de estado y el inventario documental para distinguir implementación, evidencia automatizada y aceptación externa/manual.

## Historial heredado (entradas sin versión asignada)

### Added
- Workspace npm/TypeScript con núcleo financiero, adaptador de Actual Budget, API local y shell web.
- Núcleo financiero determinista con importes en unidades menores, validación de fechas, exclusión de transferencias y normalización de transacciones divididas.
- Adaptador inyectable para la API oficial de Actual, operaciones serializadas y previsualización antes de escribir importaciones.
- API Fastify local con validación de configuración, host loopback, controles de Origin, respuestas saneadas y endpoints de lectura.
- Shell React/Vite y Compose con versión fijada de Actual Budget y puerto limitado a localhost.
- Pruebas unitarias y de API, política de cobertura, CI de auditoría/lint/typecheck/build, smoke test de Docker para Actual y lockfile npm.
- Centro de inteligencia financiera: hallazgos deterministas versionados, comparaciones de periodos equivalentes, prioridad explicada, revisión persistente, filtros, evidencia e IA local opcional.
- Proyección local de flujo de caja, propuestas y simulaciones presupuestarias, y alertas in-app configurables (#73, #83 y #74).

### Changed
- Benchmark de paginación de movimientos ampliado con datasets densos y multicuentas, muestreo de heap y recorrido de páginas sin omisiones ni duplicados en conjuntos estáticos. Los límites de ActualQL y los efectos de cambios concurrentes entre páginas se documentan en [transacciones e importaciones](docs/transactions-and-imports.md).

Las entradas heredadas se han conservado sin asignarles una fecha o versión que no estaba respaldada por el historial disponible.
