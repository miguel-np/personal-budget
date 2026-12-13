# Configuración

La aplicación valida la configuración de runtime mediante Zod. Los valores privados se guardan en `.env`, que no debe añadirse a Git. Empieza con `.env.example` y modifica solo lo necesario.

## Configuración mínima para empezar

| Variable | Para qué sirve | Valor habitual |
|---|---|---|
| `APP_HOST` | Interfaz de red de la API | `127.0.0.1` |
| `APP_PORT` | Puerto de la API | `3000` |
| `APP_ALLOWED_ORIGINS` | Orígenes web autorizados | Origins localhost definidos en la plantilla |
| `ACTUAL_SERVER_URL` | Dirección del servidor Actual | `http://127.0.0.1:5006` |
| `ACTUAL_SERVER_PASSWORD` | Contraseña del servidor Actual, si configuraste una | Vacío por defecto |
| `ACTUAL_BUDGET_ID` | Sync ID inicial opcional; normalmente se elige en Configuración | Vacío |
| `ACTUAL_SERVER_DATA_DIR` | Volumen persistente de Actual en Compose | `./.local/actual-server-data` |
| `ACTUAL_DATA_DIR` | Caché y directorio de trabajo del SDK oficial de Actual | `./.local/actual-api` |
| `APP_STATE_DIR` | Estado propio particionado por presupuesto | `./.local/personal-budget-state` |
| `STATEMENT_INBOX_FOLDERS` | Lista JSON de hasta diez rutas absolutas autorizadas para la bandeja Linux; exige activación en la interfaz | `[]` |
| `BUDGET_CURRENCY` | Divisa base de configuración | `EUR` |

No confundas `ACTUAL_SERVER_PASSWORD` con una contraseña bancaria. Personal Budget no necesita ni solicita tus credenciales bancarias.

## Runtime y diagnóstico

| Variable | Para qué sirve | Valor habitual |
|---|---|---|
| `NODE_ENV` | Entorno Node | `development` |
| `LOG_LEVEL` | Nivel de registro | `info` |
| `APP_HOST` | Host de escucha | `127.0.0.1` |
| `APP_PORT` | Puerto API | `3000` |
| `API_MAX_INFLIGHT_REQUESTS` | Máximo de solicitudes API normales admitidas simultáneamente por proceso; sin cola | `96` (entre `1` y `128`) |
| `APP_ALLOWED_ORIGINS` | Lista exacta de orígenes permitidos | Localhost de la plantilla |
| `APP_MAGICDNS_ORIGIN` | Origin HTTPS exacto de Tailscale Serve, opcional | Vacío |

La API y la web deben permanecer en loopback. `APP_MAGICDNS_ORIGIN` añade únicamente ese origin y su Host a la frontera del navegador y a Vite; no cambia las interfaces de escucha ni habilita CORS general. Debe ser un origin HTTPS canónico de un nombre completo `dispositivo.tailnet.ts.net`, sin ruta ni barra final. Consulta [Operación local](operations.md) antes de habilitar el acceso remoto. No publiques los puertos en LAN o Internet.

## IA local opcional: Ollama

La IA está desactivada por defecto. Para activarla, instala Ollama, descarga un modelo compatible y configura:

| Variable | Para qué sirve | Valor inicial |
|---|---|---|
| `AI_ENABLED` | Habilita funciones de IA local | `false` |
| `OLLAMA_BASE_URL` | Endpoint de Ollama | `http://127.0.0.1:11434` |
| `OLLAMA_MODEL` | Nombre exacto del modelo instalado | Vacío hasta configurarlo |
| `OLLAMA_REQUEST_TIMEOUT_SECONDS` | Tiempo máximo de inferencia | `120` |
| `AI_MAX_CONTEXT_CHARS` | Límite de contexto | `4000` |
| `AI_CATEGORY_CLASSIFICATION_ENABLED` | Activa clasificación híbrida | `false` |
| `AI_CATEGORY_CLASSIFICATION_INCLUDE_PAYEE` | Permite etiquetas normalizadas de beneficiario para clasificación local | `true` |

La URL remota de Ollama se rechaza. La clasificación híbrida requiere tanto `AI_ENABLED=true` como `AI_CATEGORY_CLASSIFICATION_ENABLED=true`. Desactivar la IA no desactiva los cálculos financieros deterministas.

## Proveedor cloud opcional: OpenAI API

OpenAI no se selecciona automáticamente. Para habilitarlo, añade a `.env`:

| Variable | Para qué sirve | Valor inicial |
|---|---|---|
| `OPENAI_API_KEY` | Clave de API gestionada solo por el backend | Vacío |
| `OPENAI_MODEL` | Modelo OpenAI que queda incluido automáticamente en la allowlist | Vacío |
| `OPENAI_MODELS` | Lista separada por comas de hasta 12 modelos OpenAI permitidos para selección explícita | Vacío; se combina con `OPENAI_MODEL` |
| `OPENAI_REQUEST_TIMEOUT_SECONDS` | Timeout de la petición | `45` (entre `1` y `120`) |
| `OPENAI_MAX_REQUESTS_PER_MINUTE` | Límite local de solicitudes OpenAI por proceso | `10` (entre `1` y `120`); máximo de dos simultáneas |

La interfaz exige seleccionar proveedor y modelo en cada consulta; no existe proveedor ni modelo predeterminado en el navegador. El backend solo acepta modelos incluidos en `OPENAI_MODEL` o `OPENAI_MODELS`. No se admite un endpoint configurable: el adaptador utiliza el endpoint oficial fijo de Responses API. El estado del proveedor se comprueba de forma pasiva al abrir el asistente; no se contacta con OpenAI hasta que selecciones ese proveedor y envíes una pregunta.

La ruta cloud solo admite una pregunta que declares pública o sintética; el adaptador añade directrices internas fijas y no financieras del backend, inspeccionadas también por Privacy Gateway. No consulta Actual ni envía movimientos, cuentas, saldos, agregados, objetivos, deudas, patrimonio, documentos o datos del proyecto. La política bloquea identificadores y secretos conocidos, pero la detección no garantiza anonimato ni reconoce todos los posibles datos sensibles. No pegues información personal, financiera o credenciales.

La petición usa `store: false` y no solicita streaming ni herramientas. Esto desactiva el almacenamiento de respuesta que controla ese parámetro de la API; no equivale a una garantía de retención cero ni sustituye las condiciones y controles de datos de OpenAI. La API se factura separadamente de las suscripciones ChatGPT; la aplicación muestra el uso de tokens informado por la API cuando está disponible, pero no calcula un coste monetario garantizado.

## Investigación web opcional: SearXNG

La búsqueda externa es un permiso independiente de la IA. Requiere IA habilitada, búsqueda habilitada, un modelo compatible con tool calling, proveedor SearXNG y consentimiento explícito para cada consulta.

| Variable | Para qué sirve | Valor inicial |
|---|---|---|
| `WEB_SEARCH_ENABLED` | Habilita el flujo de búsqueda | `false` |
| `WEB_SEARCH_BASE_URL` | Origin del proveedor | `http://127.0.0.1:8080` |
| `WEB_SEARCH_TIMEOUT_SECONDS` | Timeout | `8` |
| `WEB_SEARCH_MAX_RESULTS` | Máximo de resultados | `5` |
| `WEB_SEARCH_MAX_QUERY_CHARS` | Longitud máxima de consulta | `300` |
| `WEB_SEARCH_MAX_RESPONSE_KB` | Tamaño máximo de respuesta | `128` |

Los endpoints remotos requieren HTTPS. Una instancia SearXNG autohospedada puede reenviar consultas a motores upstream; revisa su configuración y privacidad antes de habilitarla. No se envían movimientos, cuentas ni agregados financieros a este flujo.

## MCP

MCP es opcional y se ejecuta por stdio; no abre un puerto TCP por defecto.

- `PERSONAL_BUDGET_API_URL`: URL de la API local cuando la configure el cliente MCP; solo se permiten hosts loopback.
- `PERSONAL_BUDGET_MCP_API_TIMEOUT_MS`: timeout de llamadas, con límites validados por el servidor.

Consulta [MCP](mcp.md) para configurar un cliente compatible y conocer el catálogo de herramientas.


## Configuración inicial y preferencias de análisis

En la primera ejecución, la aplicación ofrece un asistente para configurar el ámbito de cuentas, la divisa de presentación y una ventana histórica de hasta cinco años. El selector enumera únicamente presupuestos locales confirmados por Actual. Cada presupuesto tiene un almacén independiente en APP_STATE_DIR; ACTUAL_DATA_DIR queda reservado a la caché del SDK y al estado global legado pendiente de migración.

El estado de finalización y la ventana histórica se guardan en `app-preferences.json`, dentro del directorio de datos de Personal Budget. No alteran las variables de conexión a Actual ni los registros financieros. La marca temporal de sincronización que se muestra durante la sesión no se conserva entre reinicios y no representa una sincronización bancaria.

## Variables operativas de backup

Los scripts de backup utilizan variables adicionales como `BACKUP_DIR`, `BACKUP_ENCRYPTION_KEY_FILE` y `BACKUP_RETENTION_DAYS`. Las rutas relativas se resuelven desde la raíz del repositorio. Consulta [Backup y restauración](backup-restore.md) antes de cambiarlas.

## Seguridad de configuración

- Mantén `.env` fuera de Git y no lo compartas.
- Mantén los servicios en loopback.
- No configures proveedores remotos de IA si necesitas inferencia local.
- Habilitar Ollama no habilita automáticamente la búsqueda web.
- La búsqueda externa exige consentimiento por petición.
- No habilites operaciones de escritura por IA.
- No uses valores desconocidos ni copies configuraciones de Internet sin entender su efecto.

Los valores exactos y límites validados viven en `services/api/src/config.ts` y `.env.example`; esos archivos son la referencia al modificar el runtime.
