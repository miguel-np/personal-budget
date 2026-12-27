# Configuración

La aplicación valida la configuración de runtime mediante Zod. Los valores privados se guardan en `.env`, que no debe añadirse a Git. Empieza con `.env.example` y modifica solo lo necesario.

## Configuración mínima para empezar

| Variable | Para qué sirve | Valor habitual |
|---|---|---|
| `APP_HOST` | Interfaz de red de la API | `127.0.0.1` |
| `APP_PORT` | Puerto de la API | `3000` |
| `APP_ALLOWED_ORIGINS` | Orígenes web autorizados | Origins localhost definidos en la plantilla |
| `ACTUAL_SERVER_URL` | Dirección del servidor Actual | `http://127.0.0.1:5006` |
| `ACTUAL_SERVER_PASSWORD` | Contraseña privada del servidor local Actual; la primera instalación genera una aleatoria | Generada solo con la preparación nueva; configuración existente intacta |
| `ACTUAL_BUDGET_ID` | Sync ID inicial opcional; normalmente se elige en Configuración | Vacío |
| `ACTUAL_SERVER_DATA_DIR` | Volumen persistente de Actual en Compose | `./.local/hardened/actual-server-data` |
| `ACTUAL_DATA_DIR` | Caché y directorio de trabajo del SDK oficial de Actual | `./.local/hardened/actual-api` |
| `APP_STATE_DIR` | Estado propio particionado por presupuesto | `./.local/hardened/app-state` |
| `STATEMENT_INBOX_FOLDERS` | Lista JSON de hasta diez rutas absolutas autorizadas para la bandeja Linux; exige activación en la interfaz | `[]` |
| `BUDGET_CURRENCY` | Divisa base de configuración | `EUR` |

La primera instalación genera esta contraseña solo en un archivo `.env` nuevo y privado. Conserva el valor: no se muestra en el navegador, no se reescribe al actualizar y un resultado incierto de inicialización no autoriza cambiarlo. No confundas `ACTUAL_SERVER_PASSWORD` con una contraseña bancaria. Personal Budget no necesita ni solicita tus credenciales bancarias.

## Runtime y diagnóstico

| Variable | Para qué sirve | Valor habitual |
|---|---|---|
| `NODE_ENV` | Entorno Node | `development` |
| `LOG_LEVEL` | Nivel de registro | `info` |
| `APP_HOST` | Host de escucha | `127.0.0.1` |
| `APP_PORT` | Puerto API | `3000` |
| `API_MAX_INFLIGHT_REQUESTS` | Máximo de solicitudes API normales admitidas simultáneamente por proceso; sin cola | `96` (entre `1` y `128`) |
| `APP_ALLOWED_ORIGINS` | Lista exacta de orígenes permitidos | Localhost de la plantilla |
| `APP_ACCESS_TOKEN` | Credencial de acceso compartida de 64 caracteres hexadecimales en minúsculas. Obligatoria con MagicDNS | Vacío |
| `ACTUAL_RUNTIME_PLATFORM` | Plataforma nativa aprobada, generada por el asistente | Según la imagen verificada |
| `ACTUAL_RUNTIME_USER` | Usuario Linux sin privilegios, generado por el asistente | UID:GID del usuario local |

La imagen endurecida 26.12.0 se fija por digest en Compose y en la política de runtime; no se admite sustituirla mediante `ACTUAL_IMAGE`. No cambies las rutas, plataforma ni usuario aprobados. Conserva las instalaciones anteriores.
| `APP_MAGICDNS_ORIGIN` | Origin HTTPS exacto de Tailscale Serve, opcional | Vacío |

La API y la web deben permanecer en loopback. `APP_MAGICDNS_ORIGIN` añade únicamente ese origin y su Host a la frontera del navegador y a Vite; no cambia las interfaces de escucha ni habilita CORS general. Debe ser un origin HTTPS canónico de un nombre completo `dispositivo.tailnet.ts.net`, sin ruta ni barra final. Consulta [Operación local](operations.md) antes de habilitar el acceso remoto. No publiques los puertos en LAN o Internet.

En **Ajustes → Estado de los servicios**, despliega **Estado de los modelos** para ver la procedencia disponible en cada conexión. Un modelo configurado aún puede estar sin comprobar. Una detección de Ollama indica que el modelo figura en la lista local, no que pueda responder. Una respuesta recibida por una conexión remota indica que el adaptador aceptó una respuesta para el identificador de modelo solicitado en esta instancia del servidor; no identifica el tipo de consulta, no confirma la exactitud del contenido ni acredita funciones avanzadas. Una respuesta compatible puede ser una propuesta de herramienta sin texto. Las funciones avanzadas declaradas por el operador se muestran por separado de las observadas en una respuesta válida durante la última hora para ese modelo y esa conexión. Cuando caduca la observación, vuelve a mostrarse solo la declaración; no se realiza ninguna consulta automática. Si la procedencia no está disponible o su versión no se reconoce, no se afirma una comprobación. Actualizar el diagnóstico no envía preguntas ni revela el contenido de consultas anteriores.

## IA local opcional: Ollama

La IA está desactivada por defecto. Para activarla, instala Ollama, descarga un modelo compatible y configura:

| Variable | Para qué sirve | Valor inicial |
|---|---|---|
| `AI_ENABLED` | Habilita funciones de IA local | `false` |
| `OLLAMA_BASE_URL` | Endpoint de Ollama | `http://127.0.0.1:11434` |
| `OLLAMA_MODEL` | Nombre exacto del modelo instalado | Vacío hasta configurarlo |
| `OLLAMA_MODELS` | Hasta 12 nombres adicionales separados por comas para elegir en el Asistente. La detección no verifica que puedan generar texto. | Vacío |
| `OLLAMA_REQUEST_TIMEOUT_SECONDS` | Tiempo máximo de inferencia | `120` |
| `AI_ANALYSIS_MAX_TURNS` | Turnos de análisis local, de 2 a 4 en total, incluidos plan y respuesta | `4` |
| `AI_MAX_CONTEXT_CHARS` | Límite de contexto | `4000` |
| `AI_CATEGORY_CLASSIFICATION_ENABLED` | Activa clasificación híbrida | `false` |
| `AI_CATEGORY_CLASSIFICATION_INCLUDE_PAYEE` | Permite etiquetas normalizadas de beneficiario para clasificación local | `true` |

La URL remota de Ollama se rechaza. La clasificación híbrida requiere tanto `AI_ENABLED=true` como `AI_CATEGORY_CLASSIFICATION_ENABLED=true`. Desactivar la IA no desactiva los cálculos financieros deterministas.

Puedes elegir un modelo local distinto para cada tarea con `OLLAMA_PLANNING_MODEL` (ahorro), `OLLAMA_CATEGORY_MODEL` (categorías) y `OLLAMA_RESEARCH_MODEL` (investigación). Los campos vacíos usan el modelo que hayas indicado en `OLLAMA_MODEL`. Si el modelo elegido falla, la aplicación no prueba otro. Mantén Ollama en loopback con modelos instalados localmente y configura `OLLAMA_NO_CLOUD=1` en el proceso de Ollama.

## Proveedores compatibles con Chat Completions

En el archivo local `.env`, sustituye los identificadores de modelo por los que ofrece tu cuenta e introduce cada clave en su variable. Reinicia la aplicación y abre **Asistente → Ir a una tarea o consulta → Preguntar o buscar información → Hacer una pregunta**. Selecciona proveedor y modelo, revisa el destino y el texto y confirma el envío de una pregunta pública. Para comprobar un modelo sin exponer datos reales puedes preguntar «¿Qué significa TAE?».

```dotenv
AI_COMPATIBLE_PROVIDERS='[{"id":"custom-groq","endpoint":"https://api.groq.com/openai/v1/chat/completions","models":[{"id":"modelo-groq"}]},{"id":"custom-gemini","endpoint":"https://generativelanguage.googleapis.com/v1beta/openai/chat/completions","models":[{"id":"modelo-gemini"}]}]'
AI_GROQ_API_KEY=
AI_GEMINI_API_KEY=
```

- Admite hasta 16 proveedores con 32 modelos únicos por proveedor. Usa un identificador `custom-` seguido de una letra minúscula y hasta 39 letras minúsculas, dígitos o guiones. Para `custom-mi-servicio` la clave se lee de `AI_MI_SERVICIO_API_KEY`. Sin clave, el proveedor aparece sin configurar.
- El destino debe ser una URL HTTPS canónica terminada en `/chat/completions`, sin credenciales, parámetros ni fragmentos. Debe aceptar Bearer, mensajes `system` y `user`, `max_tokens` y `stream`. Para protocolos distintos usa una pasarela compatible de confianza o implementa un adaptador en la API. Revisa también los destinos posteriores y la retención de esa pasarela.
- Cada modelo empieza con generación de texto. Solo si has verificado cada función para ese modelo y destino, declárala en su objeto, por ejemplo `{"id":"mi-modelo","verified":["streaming","structuredOutput","toolCalling"]}`. El contrato interno admite SSE con cierre `[DONE]`, JSON Schema y propuestas de funciones. La pantalla de chat solicita únicamente texto. Las capacidades avanzadas se declaran por configuración. Puedes [probarlas individualmente](privacy.md#diagnóstico-de-conexiones-compatibles) desde el Asistente. Consultar el estado no inicia pruebas remotas.
- `OPENAI_REQUEST_TIMEOUT_SECONDS` y `OPENAI_MAX_REQUESTS_PER_MINUTE` conservan sus nombres por compatibilidad y se aplican a todos los proveedores externos del chat. Comparten la cuota por proceso y el máximo de dos consultas simultáneas. Las tarifas y los límites de la cuenta del proveedor son independientes.
- El modo **Solo local para esta consulta** limita el selector a Ollama. Para desactivar todo el chat remoto, deja vacías las claves y usa `AI_COMPATIBLE_PROVIDERS=[]`. La búsqueda web tiene un permiso separado.

## Proveedor cloud opcional: OpenAI API

OpenAI no se selecciona automáticamente. Para habilitarlo, añade a `.env`:

| Variable | Para qué sirve | Valor inicial |
|---|---|---|
| `OPENAI_API_KEY` | Clave de API gestionada solo por el backend | Vacío |
| `OPENAI_MODEL` | Modelo OpenAI que queda incluido automáticamente en la allowlist | Vacío |
| `OPENAI_MODELS` | Lista separada por comas de hasta 12 modelos OpenAI permitidos para selección explícita | Vacío; se combina con `OPENAI_MODEL` |
| `OPENAI_REQUEST_TIMEOUT_SECONDS` | Timeout de la petición | `45` (entre `1` y `120`) |
| `OPENAI_MAX_REQUESTS_PER_MINUTE` | Límite compartido de solicitudes externas de chat por proceso | `10` (entre `1` y `120`); máximo de dos simultáneas |

La interfaz exige seleccionar proveedor y modelo en cada consulta; no existe proveedor ni modelo predeterminado en el navegador. Para OpenAI, el backend solo acepta modelos incluidos en `OPENAI_MODEL` o `OPENAI_MODELS`. El adaptador nativo utiliza el endpoint oficial fijo de Responses API. El estado del proveedor se comprueba de forma pasiva al abrir el asistente; no se contacta con OpenAI hasta que selecciones ese proveedor y envíes una pregunta.

El chat general externo solo admite una pregunta que declares pública o sintética; el adaptador añade directrices internas fijas y no financieras del backend, inspeccionadas también por Privacy Gateway. No consulta Actual ni envía movimientos, cuentas, saldos, agregados, objetivos, deudas, patrimonio, documentos o datos del proyecto. La política bloquea identificadores y secretos conocidos, pero la detección no garantiza anonimato ni reconoce todos los posibles datos sensibles. No pegues información personal, financiera o credenciales. La opción independiente [Compartir mis datos](privacy.md#compartir-mis-datos) admite una selección personal con autorización específica.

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

`BACKUP_DIR` y `BACKUP_ENCRYPTION_KEY_FILE` se fijan en `./.local/hardened/backups` y `./.local/hardened/backup-key.bin` para la instalación aprobada. No se eliminan copias automáticamente. Consulta [Backup y restauración](backup-restore.md).

## Seguridad de configuración

- Mantén `.env` fuera de Git y no lo compartas.
- Mantén los servicios en loopback.
- No configures proveedores remotos de IA si necesitas inferencia local.
- Habilitar Ollama no habilita automáticamente la búsqueda web.
- La búsqueda externa exige consentimiento por petición.
- No habilites operaciones de escritura por IA.
- No uses valores desconocidos ni copies configuraciones de Internet sin entender su efecto.

Los valores exactos y límites validados viven en `services/api/src/config.ts` y `.env.example`; esos archivos son la referencia al modificar el runtime.
