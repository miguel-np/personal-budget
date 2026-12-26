# Workflows y Skills de IA para Personal Budget

## Alcance

Este repositorio incorpora perfiles de trabajo compatibles con el formato de Skills de Codex en `.agents/skills/` y cinco prompts MCP seleccionables. Las Skills orientan a un agente de desarrollo o a un asistente que las cargue explícitamente; los prompts MCP orientan a clientes MCP compatibles. **No se cargan automáticamente en el Asistente integrado**: la consulta general de Ollama no ejecuta herramientas MCP ni Skills.

Los flujos están diseñados para reutilizar los cálculos existentes de `finance-core`, Actual Budget como fuente de verdad y el servidor MCP limitado. No introducen un segundo libro financiero, agentes autónomos, conexiones bancarias, pagos ni escrituras.

## Skills incluidas

| Skill | Cuándo usarla | Herramientas MCP principales |
|---|---|---|
| `personal-finance-review` | Revisión de un periodo y comparación temporal | `compare_periods`, `get_financial_findings`, `get_spending_by_category` |
| `budget-coach` | Interpretar alertas y evaluar ajustes | `get_budget_alerts`, `get_budget_improvement_context`, `simulate_budget_change` |
| `cash-flow-review` | Revisar previsión de liquidez | `project_cash_flow` (con `reserveMinor` opcional), `get_recurring_candidates` |
| `recurring-payment-audit` | Revisar patrones candidatos de recurrencia | `get_recurring_candidates` |
| `wealth-review` | Revisar patrimonio y cobertura | `get_net_worth_summary` |
| `tax-research` | Investigar información fiscal pública con fuentes | Flujo de investigación web de la aplicación; no requiere ni recibe datos financieros MCP |

## Prompts MCP

Cinco prompts, uno por cada skill con herramientas MCP; `tax-research` no tiene prompt porque no usa MCP.

- `monthly_financial_review`: requiere `startDate`, `endDate`, `previousStartDate` y `previousEndDate` (`YYYY-MM-DD`). Atención: la herramienta `compare_periods` nombra los campos del periodo actual `currentStartDate` y `currentEndDate`.
- `budget_coaching`: admite `month` (`YYYY-MM`, por defecto el mes actual de la aplicación) y `periodMonths` de 3, 6 o 12 (por defecto 6).
- `cash_flow_review`: admite `horizonDays` de 7, 30 o 90 (por defecto 30).
- `recurring_payment_audit`: requiere `startDate` y `endDate`.
- `wealth_review`: no requiere argumentos.

## Parámetros de herramientas que conviene conocer

- `project_cash_flow`: `horizonDays` (7, 30 o 90), `reserveMinor` (entero ≥ 0, umbral de reserva en unidades menores) y `recurringCandidateIds` (hasta 50 IDs con formato `rc_` + 24 hexadecimales). Los candidatos solo se incluyen si la persona los selecciona expresamente.
- `get_recurring_candidates`: `limit` de 1 a 50.
- `simulate_budget_change`: `reductionPercent` de 0 a 100; devuelve `persisted: false`.
- Los periodos de las herramientas deben estar ordenados y no superar cinco años.

Catálogo completo en [MCP](mcp.md).

## Uso de las Skills

Las Skills viven en `.agents/skills/<nombre>/SKILL.md`. Cada agente compatible con este formato debe cargarlas explícitamente; este repositorio no documenta ni verifica un procedimiento de instalación específico para un cliente concreto.

## Reglas de uso

1. Los importes, porcentajes, comparaciones y proyecciones autoritativas proceden del backend; el modelo no recalcula ni inventa cifras.
2. Distinguir `observed`, `estimated`, `candidate` y `suggestion`. Un candidato recurrente no demuestra que exista una suscripción o un cargo futuro.
3. Un patrimonio con cobertura incompleta no se presenta como total consolidado. Si `netWorthMinor` es `null`, explicar el motivo y no fabricar una cifra alternativa.
4. Las propuestas presupuestarias son hipótesis revisables. Usar simulaciones no persistentes; no guardar escenarios ni cambiar categorías, objetivos o presupuestos desde estos flujos.
5. La proyección de caja es un estimado basado en saldos comunicados por Actual, movimientos futuros registrados, compromisos y recurrencias confirmadas. No equivale a saldo bancario disponible o garantizado.
6. Para investigación fiscal, exigir que la persona indique jurisdicción, materia, ejercicio fiscal, año de presentación y fecha de referencia (comunidad autónoma, municipio, tipo de contribuyente o fecha del hecho solo si son relevantes y los aporta); usar fuentes oficiales y mantener la búsqueda externa separada del contexto financiero. La investigación es informativa y no sustituye asesoramiento fiscal o jurídico cualificado.
7. No enviar movimientos, extractos, nombres, cuentas ni documentos a proveedores cloud sin una autorización independiente y explícita. No hay fallback remoto implícito.

## Seguridad y privacidad

- MCP continúa por stdio, dirigido a una API loopback, con lista de herramientas cerrada, límites de llamadas, timeout y tamaño de respuesta.
- Se omiten identificadores de cuentas/activos y de eventos cuando no son necesarios para explicar los resultados.
- El servidor MCP no expone shell, SQL, filesystem, navegación general ni herramientas de escritura.
- La consulta general de Ollama no ejecuta herramientas. El análisis financiero local y el plan público con ejecución local usan operaciones internas de solo lectura y simulaciones acotadas por el backend, sin cargar estas Skills ni depender del transporte MCP. Un cliente MCP externo recibe los datos permitidos por sus herramientas; comprueba dónde los procesa antes de conectarlo.
- No incluyas `.env`, exportaciones, extractos ni backups en Skills o prompts.

Consulta [MCP](mcp.md), [IA local](local-ai.md), [privacidad](privacy.md) y [flujo de caja](cash-flow.md).
