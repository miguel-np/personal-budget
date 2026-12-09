# MCP: herramientas locales y límites

El servidor MCP de Personal Budget (`personal-budget-readonly`, versión de servidor `0.3.0`, protocolo `2024-11-05`) se ejecuta por stdio con `npm run mcp:serve`. Es una integración opcional de solo consulta: no abre un puerto de red y debe lanzarse desde la raíz del repositorio con la API local en marcha. La prueba de interoperabilidad usa `@modelcontextprotocol/client` 2.4.0 (SDK v2) en modo `legacy`; el servidor conserva el handshake 2024-11-05 sin cambios. El SDK v2 mantiene compatibilidad con la era legacy desde 2024-10-07 hasta 2025-11-25.

## Conexión

- API de destino: `http://127.0.0.1:3000` por defecto. `PERSONAL_BUDGET_API_URL` solo admite hosts loopback (`127.0.0.1`, `localhost`, `::1`) sin credenciales en la URL; en caso contrario el servidor termina con error.
- Timeout de las peticiones a la API: 5000 ms por defecto; `PERSONAL_BUDGET_MCP_API_TIMEOUT_MS` admite enteros de 100 a 30000.
- Protocolo JSON-RPC por líneas en stdin/stdout; los diagnósticos van solo a stderr.
- Para un cliente de escritorio, configura el comando `node` con `services/mcp/server.mjs` del checkout local.

## Autorización explícita de datos

El servidor deniega el acceso financiero por defecto. Si `PERSONAL_BUDGET_MCP_ALLOWED_TOOLS` no existe o está vacío, el handshake sigue disponible, pero `tools/list` y `prompts/list` no publican herramientas ni prompts financieros y las llamadas directas responden con un resultado MCP de error (`isError: true`) sin consultar la API.

Para autorizar el intercambio, configura `PERSONAL_BUDGET_MCP_ALLOWED_TOOLS` en el **entorno del proceso MCP que inicia el cliente**, con una lista separada por comas de nombres exactos. Por ejemplo:

```text
PERSONAL_BUDGET_MCP_ALLOWED_TOOLS=get_monthly_summary,get_net_worth_summary
```

La concesión se aplica tanto a la enumeración como a la ejecución. No se admiten comodines, nombres desconocidos, entradas vacías ni duplicados; la configuración inválida impide iniciar el servidor. Cada prompt solo se publica si todas las herramientas que necesita están autorizadas.

La lista es también la decisión explícita de entregar esas respuestas al cliente MCP. **No acredita que el cliente o su modelo sean locales**: si el cliente reenvía resultados a un proveedor remoto, ese proveedor puede recibir los datos financieros autorizados. El servidor MCP no controla ni puede verificar ese tratamiento posterior. Autoriza únicamente las herramientas necesarias y revisa la política del cliente/proveedor antes de conceder acceso.

Para revocar el permiso, elimina la variable o déjala vacía en la configuración del cliente y reinicia el proceso MCP. La revocación no puede retirar datos que un cliente ya haya recibido.

## Herramientas (12; solo se publican las autorizadas)

Todas son de consulta o simulación no persistente. Los esquemas rechazan parámetros adicionales.

| Herramienta | Fuente local | Alcance |
|---|---|---|
| `get_monthly_summary` | `GET /api/v1/reports/summary` | Totales deterministas de un mes natural (`month`, `YYYY-MM`). |
| `get_spending_by_category` | `GET /api/v1/reports/summary` | Totales por categoría de un periodo explícito. |
| `compare_periods` | `GET /api/v1/reports/summary` | Compara dos periodos (`currentStartDate`, `currentEndDate`, `previousStartDate`, `previousEndDate`). |
| `get_yearly_overview` | `GET /api/v1/reports/summary` | Resumen de cada mes de un año (2000–2100). |
| `get_uncategorized_transactions` | `GET /api/v1/transactions` | Hasta 200 movimientos sin categoría: ID, fecha, importe y cuenta; sin conceptos ni notas. |
| `get_recurring_candidates` | `GET /api/v1/insights/recurring` | Candidatos históricos calculados por el detector compartido y separados por cuenta, categoría y divisa nativa (`limit` 1–50). Son patrones, no garantías. |
| `simulate_budget_change` | `GET /api/v1/reports/summary` | Reducción hipotética de una categoría (`reductionPercent` 0–100); devuelve `isEstimate: true` y `persisted: false`. |
| `get_financial_findings` | `GET /api/v1/intelligence/findings` | Hallazgos y evidencias de un periodo explícito; omite IDs de cuentas. |
| `get_budget_alerts` | `GET /api/v1/budget-alerts` | Alertas activas y resumen por categoría de un mes (`month` opcional). |
| `get_budget_improvement_context` | `GET /api/v1/budget-improvements` | Línea base determinista, propuestas, supuestos y contexto de objetivos (`periodMonths`: 3, 6 o 12). |
| `project_cash_flow` | `POST /api/v1/cash-flow/project` | Estimación a 7, 30 o 90 días (`horizonDays`), con `reserveMinor` y hasta 50 `recurringCandidateIds` (`rc_` + 24 hex) opcionales. |
| `get_net_worth_summary` | `GET /api/v1/wealth/summary` | Totales patrimoniales y cobertura; los identificadores de cuentas y activos se reducen a recuentos. |

El `POST` de `project_cash_flow` no modifica datos: es el contrato de cálculo de una proyección, no persiste nada y no crea compromisos. Su respuesta MCP omite IDs de eventos y nombres de cuentas, y limita los candidatos devueltos a 30 (`truncated` lo indica).

## Prompts (5)

Publicados con `prompts/list` y `prompts/get` solo cuando todas sus herramientas requeridas están autorizadas: `monthly_financial_review`, `budget_coaching`, `cash_flow_review`, `recurring_payment_audit` y `wealth_review`. Orientan al cliente a usar solo las herramientas compatibles y a separar hechos observados, estimaciones y candidatos. Argumentos y skills asociadas: [Workflows y Skills de IA](ai-workflows.md).

## Límites

- Lista de herramientas cerrada: sin SQL libre, shell, filesystem, red pública ni escrituras.
- Periodos ordenados y de como máximo cinco años; fechas `YYYY-MM-DD` válidas.
- Respuestas de hasta 64 KiB (65 536 caracteres serializados) y lectura HTTP con límite de bytes en streaming.
- Hasta 24 llamadas de herramienta por sesión; líneas de entrada de hasta 8192 caracteres.

## Pruebas y validación

- `services/mcp/tests/` incluye pruebas de protocolo (subproceso con API sintética), de interoperabilidad con `@modelcontextprotocol/client` 2.4.0 y de límites. Verifica explícitamente la negociación legacy y las respuestas MCP `isError: true` del SDK v2 para herramientas desconocidas/no autorizadas y argumentos inválidos. No requiere Internet, Ollama ni datos reales.
- Validación en vivo histórica (25-oct-2026, anterior a v0.2): el cliente SDK conectado a la API local real listó entonces las 7 herramientas originales. El catálogo actual tiene 12; esa validación no cubre las cinco herramientas añadidas ni los prompts.
- La comprobación con un cliente de escritorio concreto sigue siendo manual y opcional.

## Privacidad

El asistente Ollama integrado en la aplicación sigue sin herramientas. Estas capacidades solo están disponibles para un cliente MCP externo que el usuario conecte expresamente. Los resultados se entregan a ese cliente y modelo cuando invoca una herramienta; el transporte local no garantiza que un modelo remoto procese la información localmente. Consulta [Privacidad](privacy.md) y [ADR-0003](decisions/0003-mcp-permissions.md).
