# Estado de implementación

**Snapshot documental:** 12-dic-2026.  
**Rama de referencia:** `main`.  
**SHA funcional consultado:** `79f4230f33330066739f9ae6a3db8e14058cd902`.

El snapshot refleja el estado de `main` consultado para esta revisión. Este documento no sustituye el estado operativo de issues o PR futuras: consulta GitHub antes de decidir si una propuesta está integrada o validada.

## Versiones del snapshot

| Componente | Versión observada |
|---|---:|
| Node.js | 26.14.0 |
| npm CLI | 12.2.3 |
| Actual Budget server objetivo | 26.12.0 |
| `@actual-app/api` | 26.12.0 |
| Servidor MCP | 0.3.0 |
| Protocolo MCP | `2024-11-05` |

Compose fija la imagen endurecida aprobada de Actual 26.12.0 por digest y el SDK corresponde a la misma versión. No hay transiciones de actualización o migración aprobadas desde instalaciones anteriores. La política y el alcance de la recuperación están en [Actualizaciones seguras](safe-updates.md) y [Compatibilidad de actualizaciones](update-compatibility.json).

## Estado técnico de las capacidades

| Área | Estado observado | Alcance y límite |
|---|---|---|
| Núcleo financiero | Integrado | Actual Budget es la fuente de verdad; `finance-core` contiene contratos neutrales y cálculos deterministas. |
| Gestión diaria | Integrada | Resumen, cuentas, movimientos, transferencias, divisiones, presupuestos e informes. |
| Importación | Integrada | Selección manual CSV/OFX y QFX compatible y bandeja local de carpetas en Linux; previsualización, conciliación y confirmación obligatorias; los resultados parciales o inciertos requieren recuperación y revisión explícita. |
| Bandeja local de extractos | Integrada | Exploración revocable de carpetas Linux configuradas (cada 30 s), CSV/OFX y QFX compatible, límites por exploración, pausa al reiniciar y confirmación explícita; no descarga datos bancarios. |
| Multidivisa | Integrada | Divisas y tasas manuales/locales fechadas; no hay cotizaciones automáticas. |
| Planificación | Integrada | Candidatos recurrentes, sugerencias híbridas, previsiones, objetivos, compromisos y simulaciones. |
| Inteligencia financiera | Integrada | Hallazgos, anomalías, revisiones, flujo de caja, propuestas y alertas locales. No se determina automáticamente la causa de una variación. |
| Patrimonio y documentos | Integrada | Activos/pasivos externos, valoraciones manuales, documentos privados y vínculos comprobados. |
| Backup y portabilidad | Integrada | Backup cifrado de Actual, diez almacenes JSON propios inventariados por presupuesto y documentos binarios incluidos en el manifiesto. Creación supervisada desde Configuración cuando está disponible, con confirmación y pausa temporal; alternativa por comando local. La restauración se realiza mediante comando local, sustituye datos y requiere confirmación. |
| IA local | Integrada como capacidad opcional | Ollama local; el chat integrado recibe agregados calculados por backend, no dispone de herramientas ni puede escribir datos. |
| MCP | Integrado como capacidad opcional | Servidor stdio v0.3.0, protocolo `2024-11-05`, 12 herramientas de consulta/simulación no persistente y 5 prompts. La autorización se concede por nombres exactos. En este snapshot, la interoperabilidad se registró con `@modelcontextprotocol/client` 2.4.0 (SDK v2, negociación legacy) contra una API sintética. Para la versión vigente, consulta la [referencia de versiones](version-baseline.md). |
| Investigación web | Código integrado; aceptación operativa externa pendiente | Búsqueda consentida, SearXNG separado del contexto financiero y recuperación oficial acotada. No constituye dictamen jurídico ni acredita vigencia aplicable. |

Las seis Skills del proyecto están en `.agents/skills/`: `personal-finance-review`, `budget-coach`, `cash-flow-review`, `recurring-payment-audit`, `wealth-review` y `tax-research`. Requieren que un agente o cliente compatible las cargue explícitamente; no se cargan automáticamente en el chat Ollama integrado. Consulta [Workflows y Skills de IA](ai-workflows.md).

Para conocer el comportamiento desde la perspectiva de usuario, consulta [Catálogo de funcionalidades](features.md). Los detalles técnicos están en [Arquitectura](architecture.md), [Privacidad](privacy.md), [Backup](backup-restore.md) y las guías específicas.

## Cambios integrados hasta el snapshot

- [PR #212](https://github.com/miguel-np/personal-budget/pull/212): identidad CSV estable, conciliación por `imported_id`, protección ante escrituras parciales o inciertas.
- [PR #222](https://github.com/miguel-np/personal-budget/pull/222): análisis determinista de pequeños gastos por beneficiario, cuenta, categoría y divisa nativa; tendencias, reembolsos, recurrencias candidatas, anualización condicionada y panel en Inicio.
- [PR #242](https://github.com/miguel-np/personal-budget/pull/242): bandeja local de extractos CSV/OFX, exploración de carpetas Linux revocable, límites de lectura, revisión de resultados inciertos y confirmación explícita.
- [PR #243](https://github.com/miguel-np/personal-budget/pull/243): centro de decisiones y revisión reversible de anomalías y comercios nuevos.
- [PR #213](https://github.com/miguel-np/personal-budget/pull/213): Actual Budget server y SDK 26.12.0.
- [PR #214](https://github.com/miguel-np/personal-budget/pull/214): Node.js 26.14.0 y npm 12.2.3.

## Aceptación externa o revisión especializada pendiente

| Capacidad | Estado técnico | Condición pendiente |
|---|---|---|
| Investigación web controlada (#84) | Código integrado | Mantener separada la integración de la aceptación operativa completa. |
| Aceptación live de búsqueda (#106) | Procedimiento local opt-in documentado | Ejecutar en el equipo local con API loopback y SearXNG configurado; revisar tráfico y logs reales. |
| Corpus fiscal/legal (#108) | Corpus integrado | Revisión y aprobación humana competente de los resultados esperados. |
| Evidencia y discrepancias (#110) | Cotejo y clasificación técnica integrados | Revisión semántica independiente y de soporte por afirmación. |
| MCP con cliente de escritorio concreto | Protocolo por stdio 2024-11-05 | La conexión con un cliente de escritorio real sigue siendo una comprobación manual. |


Una cita literal acredita que el fragmento está presente, no que respalde semánticamente una conclusión. La recuperación de una fuente oficial tampoco certifica por sí sola su vigencia o aplicabilidad jurídica.

## Aceptación del entorno Windows + WSL2

La issue #31 se cerró después de registrar una aceptación manual en Ubuntu sobre WSL2 el 1-nov-2026. El registro incluyó instalación limpia, presupuesto sintético aislado, acceso desde navegador Windows, diagnóstico de fallos, parada/reinicio y comprobación de persistencia tras reiniciar WSL2.

Esa aceptación acredita el entorno y las versiones registrados entonces. No certifica automáticamente Node.js 26.14.0, npm 12.2.3, Actual 26.12.0 ni instalaciones posteriores. Consulta la guía de [instalación](installation.md) para repetir la aceptación en el entorno objetivo.

## Gobernanza y limitaciones

- El estado abierto/cerrado de issues y PR se consulta en GitHub.
- El roadmap expresa dirección estratégica, no el estado operativo del backlog.
- No se declara seguridad absoluta ni ausencia permanente de vulnerabilidades.
- La baseline de dependencias y versiones está en [version-baseline.md](version-baseline.md).
