# MCP: herramientas locales y límites

El servidor MCP de Personal Budget (`personal-budget-readonly`, versión de servidor `0.3.0`, protocolo `2024-11-05`) se ejecuta por stdio con `npm run mcp:serve`. Es una integración opcional de solo consulta: no abre un puerto de red y debe lanzarse desde la raíz del repositorio con la API local en marcha. El cliente debe negociar el protocolo 2024-11-05; en el SDK v2 de MCP corresponde al modo legacy.

## Conexión

- API de destino: `http://127.0.0.1:3000` por defecto. `PERSONAL_BUDGET_API_URL` solo admite hosts loopback (`127.0.0.1`, `localhost`, `::1`) sin credenciales en la URL; en caso contrario el servidor termina con error.
- Si Personal Budget requiere autenticación, proporciona `APP_ACCESS_TOKEN` en el entorno privado del proceso MCP. El servidor envía la credencial Bearer a la API de loopback y rechaza redirecciones.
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
| `get_yearly_overview` | `GET /api/v1/reports/yearly-totals` | Resumen de cada mes de un año (2000–2100). |
| `get_uncategorized_transactions` | `GET /api/v1/transactions` | Hasta 200 movimientos sin categoría: ID, fecha, importe y cuenta; sin conceptos ni notas. |
| `get_recurring_candidates` | `GET /api/v1/insights/recurring` | Beneficiario, ID de cuenta y categoría, divisa, importes, fechas, frecuencia, señales, ámbito y avisos (`limit` 1–50). Son patrones, no garantías. |
| `simulate_budget_change` | `GET /api/v1/reports/summary` | Reducción hipotética de una categoría (`reductionPercent` 0–100); devuelve `isEstimate: true` y `persisted: false`. |
| `get_financial_findings` | `GET /api/v1/intelligence/findings` | Hallazgos, métricas y evidencias. Los títulos pueden incluir beneficiarios u objetivos. Omite IDs de cuentas. |
| `get_budget_alerts` | `GET /api/v1/budget-alerts` | Alertas activas y resumen por categoría de un mes (`month` opcional). |
| `get_budget_improvement_context` | `GET /api/v1/budget-improvements` | Línea base, propuestas, supuestos y objetivos con nombres, importes, fechas y proyecciones (`periodMonths`: 3, 6 o 12). |
| `project_cash_flow` | `POST /api/v1/cash-flow/project` | Estimación a 7, 30 o 90 días (`horizonDays`), con `reserveMinor` y hasta 50 `recurringCandidateIds` (`rc_` + 24 hex) opcionales. |
| `get_net_worth_summary` | `GET /api/v1/wealth/summary` | Totales patrimoniales y cobertura; los identificadores de cuentas y activos se reducen a recuentos. |

El `POST` de `project_cash_flow` no modifica datos: es el contrato de cálculo de una proyección, no persiste nada y no crea compromisos. Su respuesta MCP omite IDs de eventos y nombres de cuentas, y limita los candidatos devueltos a 30 (`truncated` lo indica).

## Prompts (5)

Publicados con `prompts/list` y `prompts/get` solo cuando todas sus herramientas requeridas están autorizadas: `monthly_financial_review`, `budget_coaching`, `cash_flow_review`, `recurring_payment_audit` y `wealth_review`. Orientan al cliente a usar solo las herramientas compatibles y a separar hechos observados, estimaciones y candidatos. Argumentos y skills asociadas: [Workflows y Skills de IA](ai-workflows.md).

## Límites

- Lista de herramientas cerrada: sin SQL libre, shell, filesystem, red pública ni escrituras.
- Periodos ordenados y de como máximo cinco años; fechas `YYYY-MM-DD` válidas.
- Respuestas de hasta 64 KiB (65 536 bytes UTF-8 del resultado serializado) y lectura HTTP con límite de bytes en streaming.
- Hasta 24 llamadas de herramienta por sesión; líneas de entrada de hasta 8192 caracteres.

## Privacidad

El asistente Ollama integrado en la aplicación sigue sin herramientas. Estas capacidades solo están disponibles para un cliente MCP externo que el usuario conecte expresamente. Los resultados se entregan a ese cliente y modelo cuando invoca una herramienta; el transporte local no garantiza que un modelo remoto procese la información localmente. Consulta [Privacidad](privacy.md) y [ADR-0003](decisions/0003-mcp-permissions.md).

## Asistente de clientes stdio

1. Desde la raíz ejecuta `npm run mcp:clients -- setup`. Asigna un alias distinto a cada cliente. Revisa el catálogo y la tabla anterior. Intro deja el perfil sin acceso.
2. Confirma la selección y copia el objeto JSON en la entrada del servidor en tu cliente. Usa solo clientes locales de confianza. El cliente puede reenviar las respuestas a su proveedor.
3. Con la API local iniciada, comprueba `tools/list` y `prompts/list`. Para reproducir la configuración sin asistente usa `npm run mcp:clients -- configure escritorio get_net_worth_summary`. Solo aparecerán esa herramienta y el prompt `wealth_review`.
4. Usa `npm run mcp:clients -- status` para consultar la validez de la configuración, permisos, presencia reciente (tres segundos) y última llamada del perfil. Un proceso reciente puede estar esperando al cliente. «Inicialización MCP observada» indica que se recibió la notificación de inicio tras responder a la solicitud de inicialización; no acredita la identidad del cliente ni el acceso a la API. Si algún perfil no se puede leer o no es válido, se indica sin mostrar su contenido y el diagnóstico continúa con los demás. Usa `npm run mcp:clients -- revoke escritorio` para invalidar el lanzamiento y desconectar los procesos en aproximadamente un segundo. Reconfigurar también invalida los comandos anteriores. Sustituye el comando del cliente para reconectar.

El modo gestionado usa el perfil en lugar de la lista del entorno. Guarda permisos y última actividad en `~/.personal-budget/mcp-clients`, sin argumentos ni respuestas. Usa un perfil por proceso, pues sesiones simultáneas comparten el indicador de actividad. El alias identifica una configuración, no autentica procesos del mismo usuario. Quien pueda ejecutar programas locales también puede iniciar el servidor clásico, editar perfiles o consultar directamente la API. Revocar no recupera datos entregados.

### Revisar permisos antes de conectar

Ejecuta `npm run mcp:clients -- preview get_net_worth_summary,get_budget_alerts` para revisar las herramientas solicitadas y los prompts efectivos sin conceder permisos ni consultar datos. El asistente de configuración incluye esta vista antes de confirmar. En este ejemplo aparece `wealth_review`. Para `budget_coaching` faltarían dos permisos.

Los resúmenes mensuales y las comparaciones de periodos solo exponen fechas, moneda, ingresos, gastos, ahorro, número de movimientos, recuento de movimientos sin convertir y recuento de avisos. El campo `warningCount` sustituye al texto libre de los avisos y vale null si no se conoce. La comparación devuelve `delta: null` si no puede confirmar las mismas cuentas y las fechas pedidas, si falta actividad en alguno de los periodos o si no se han convertido todos los movimientos. Revisa las advertencias en la aplicación antes de interpretar una cifra. El desglose por categoría exige su propio permiso y omite identificadores internos.

### Permisos por campo en perfiles gestionados

Además de elegir herramientas, puedes limitar los campos que devuelve cada una. Por ejemplo, estos comandos permiten consultar la frecuencia y el número de cargos sin entregar el beneficiario, las fechas ni el identificador de cuenta.

```bash
npm run mcp:clients -- preview get_recurring_candidates '{"get_recurring_candidates":["candidates.occurrenceCount","candidates.estimatedFrequency"]}'
npm run mcp:clients -- configure escritorio get_recurring_candidates '{"get_recurring_candidates":["candidates.occurrenceCount","candidates.estimatedFrequency"]}'
npm run mcp:clients -- status
npm run mcp:clients -- revoke escritorio
```

Cada ruta apunta a un valor escalar. Las listas mantienen su estructura. Una ruta desconocida no devuelve valores. No se admiten comodines ni listas vacías. Las herramientas incluidas sin una lista de campos entregan la respuesta normal. La selección se aplica al texto y al resultado estructurado antes de devolverlos. Los recuentos y la señal de recorte de nivel superior se conservan. Tras reconfigurar, reemplaza el comando del cliente.

Las alertas y propuestas indican los recuentos por colección en `pagination`. El valor `truncated` indica si se recortó alguna colección. Los movimientos usan el total del servidor y devuelven `null` si se desconoce. El resumen anual lee una vez por cuenta y marca la cobertura de conversión de cada mes con `allAmountsConverted`. Esa marca no acredita que el historial esté completo.
