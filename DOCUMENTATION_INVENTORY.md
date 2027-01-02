# Inventario de documentación

Este inventario facilita encontrar la documentación versionada. La ruta de entrada para una persona nueva es `README.md` → `docs/installation.md` → `docs/usage.md`. El índice detallado está en [docs/index.md](docs/index.md).

## Inicio y experiencia de usuario

- README.md — presentación del proyecto, requisitos, inicio diario y rutas por perfil.
- docs/index.md — índice por tipo de lector y tema.
- docs/product-experience.md — visión del acompañante financiero, recorridos, arquitectura de información, modelo de hallazgos, privacidad y validación.
- docs/installation.md — instalación paso a paso en Windows + WSL2.
- docs/auditoria-autonomia.md — diagnóstico inicial de dependencias y referencia a las mejoras de autonomía.
- docs/usage.md — guía práctica de uso.
- docs/features.md — catálogo de las doce secciones y funciones transversales.
- docs/glossary.md — vocabulario explicado para principiantes.
- docs/configuration.md — variables de entorno y servicios opcionales.
- docs/troubleshooting.md — diagnóstico y resolución segura de problemas.
- docs/operations.md — arranque, parada, puertos y mantenimiento local.

## Funcionalidades y dominio financiero

- docs/transactions-and-imports.md — movimientos, importación y rendimiento.
- docs/ofx-import.md — perfiles, codificaciones, conciliación y seguridad OFX.
- docs/account-scope.md — ámbito global de cuentas.
- docs/multi-currency.md — divisas, conversiones y trazabilidad.
- docs/planning.md — recurrentes, clasificación híbrida y previsiones.
- docs/planning-goals.md — objetivos de ahorro y compromisos.
- docs/debt-planner.md — amortización, escenarios y exportación.
- docs/financial-intelligence.md — hallazgos, anomalías y evidencia.
- docs/periodic-financial-review.md — revisión semanal/mensual.
- docs/cash-flow.md — proyección de flujo de caja y límites.
- docs/budget-improvements.md — propuestas y simulaciones presupuestarias.
- docs/budget-alerts.md — alertas locales configurables.
- docs/wealth-and-evidence.md — patrimonio, justificantes y portabilidad.
- docs/export-formats.md — exportación PDF/XLSX/CSV/JSON.

## Arquitectura, desarrollo y calidad

- docs/architecture.md — componentes, límites y flujos de datos.
- docs/external-mcp.md — integraciones externas MCP para consultas públicas desde la terminal.
- docs/economic-data-gateway.md — procedencia, contrato y límites de las series estadísticas oficiales.
- docs/official-source-review.md — inventario reproducible y evaluación preliminar de fuentes nacionales.
- docs/provider-contracts.md — contratos financieros neutrales y conformidad.
- docs/development.md — guía de desarrollo para principiantes.
- docs/maintainability.md — presupuestos de tamaño y modularización.
- docs/design-system.md — sistema visual y accesibilidad.
- docs/api-performance.md — rendimiento y carga sintética.
- docs/version-baseline.md — versiones fijadas y política de auditoría.
- docs/implementation-status.md — capacidades y evidencias técnicas.
- docs/roadmap.md — dirección estratégica del proyecto.
- docs/scope-policy.md — ciclo de vida y criterios de entrada/salida.
- docs/update-compatibility.json — política versionada de compatibilidad de Actual; no contiene transiciones activas heredadas.

## IA e integraciones

- docs/local-ai.md — Ollama, contexto, privacidad y límites.
- docs/web-search.md — borradores multiproveedor, consentimiento, SearXNG, fuentes oficiales y aceptación aislada.
- docs/mcp.md — perfiles de clientes y servidor MCP stdio: 12 herramientas de solo consulta, 5 prompts, límites y validación.
- docs/ai-workflows.md — workflows MCP y seis Skills de IA (`.agents/skills/`), con parámetros y reglas de uso.
- docs/legal-tax-corpus.md — corpus de regresión jurídico-fiscal.

## Privacidad, operación y gobernanza

- docs/privacy.md — privacidad y flujos de datos.
- SECURITY.md — política de seguridad y canal de reporte.
- docs/security-audit.md — auditoría fechada (1-dic-2026) de dependencias, secretos, SSRF, XSS, CSRF y riesgos residuales.
- docs/backup-restore.md — backup/restauración cifrados.
- docs/safe-updates.md — actualización segura y rollback.
- docs/p2-acceptance.md — criterios y aceptación P2.
- docs/ui-audit-2026-11.md — informe fechado (2026-11-05) de la auditoría de UI y su evidencia.
- docs/licensing.md — licencias de terceros y datos del usuario.
- CONTRIBUTING.md — contribuciones y validación.
- SUPPORT.md — soporte.
- CODE_OF_CONDUCT.md — conducta.
- CHANGELOG.md — historial de cambios.
- LICENSE — licencia del código original.

## Decisiones y plantillas

- docs/decisions/0001-local-first.md — diseño local-first.
- docs/decisions/0002-actual-budget.md — Actual Budget como motor financiero.
- docs/decisions/0003-mcp-permissions.md — permisos MCP.
- docs/decisions/0004-actual-budget-dependency.md — dependencia de Actual y evolución del proveedor.
- docs/decisions/0005-ai-workspace-privacy.md — privacidad del espacio de IA.
- docs/decisions/adr-issue-229-budget-state-partitioning.md — partición del estado por presupuesto.
- docs/manual-acceptance-196.md — comprobaciones pendientes y evidencia de aceptación manual.
- AUDITORIA.md — auditoría de documentación, infraestructura y seguridad.
- docs/auditoria-imagenes.csv — inventario de alertas de las imágenes y referencia inicial de CI.
- docs/hardened-actual.md — compilación de la imagen con parches y aceptación de seguridad.
- docs/hardened-actual-findings.csv — alertas del prototipo Debian 13 antes de cambiar a Alpine.
- .github/ISSUE_TEMPLATE/* — plantillas de issues.
- .github/PULL_REQUEST_TEMPLATE.md — plantilla de PR.

## Skills y perfiles de agentes

- .agents/skills/personal-finance-review/SKILL.md, budget-coach, cash-flow-review, recurring-payment-audit, wealth-review y tax-research (cada una en su `SKILL.md`) — Skills financieras del proyecto, descritas en docs/ai-workflows.md.
- .agents/skills/impeccable/ — skill de diseño con su propio `NOTICE.md`; no es una Skill financiera. Su hook está en .codex/hooks.json.
- .github/agents/*.agent.md — perfiles de agentes de mantenimiento (arquitectura, DevOps/release, documentación, UX frontend, producto, QA, repositorio y seguridad).
- .github/workflows/ci.yml y security.yml — workflows de CI y seguridad citados por docs/security-audit.md.
