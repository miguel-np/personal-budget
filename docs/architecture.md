# Arquitectura

## Resumen

Personal Budget es una aplicación web local. El navegador se comunica con la API Fastify en loopback; el backend coordina el adaptador oficial de Actual, los cálculos deterministas, el estado propio y los proveedores de IA. Ollama procesa el contexto financiero local. Los proveedores remotos reciben una pregunta pública confirmada o una selección personal revisada por separado. El navegador no accede directamente a la base de datos financiera, a Ollama ni a las APIs de proveedores.

~~~mermaid
flowchart TD
  U[Browser localhost] --> W[React + TypeScript]
  W --> B[API local Fastify]
  B --> A[Actual adapter]
  A --> AB[Actual Budget]
  B --> F[finance-core determinista]
  B --> PG[Privacy Gateway · clasificación y política de salida]
  PG --> O[Ollama local opcional · análisis financiero local]
  PG --> CC[Chat Completions por HTTPS · pregunta pública o selección personal autorizada]
  PG --> OA[OpenAI Responses API · pregunta pública o selección personal autorizada]
  PG --> S[SearXNG configurado · solo consentimiento]
  S --> X[Motores upstream del buscador]
  B --> P[Almacenes locales versionados]
  M[MCP stdio · read-only] --> B
~~~

## Frontera del navegador y runtime local

El frontend compilado se sirve en loopback y entrega una CSP efectiva desde Vite Preview. La política permite scripts, hojas de estilo y conexiones del mismo origen, limita imágenes/fuentes a los esquemas locales necesarios y bloquea objetos, framing, bases y formularios externos. No habilita `unsafe-eval` ni `unsafe-inline` en scripts o elementos de estilo. La única excepción es `style-src-attr 'unsafe-inline'`, limitada a atributos dinámicos usados por barras de progreso; `style-src-elem` sigue restringido a recursos del mismo origen. El servidor de desarrollo y Preview permiten el hostname MagicDNS configurado opcionalmente, además de los hosts locales, y no habilitan CORS general. Ni Vite Preview ni Helmet emiten HSTS en el runtime HTTP local.

La API comprueba Host, Origin, Referer y Fetch Metadata mediante un hook `onRequest`, anterior al parseo del cuerpo y a los controladores. Host debe pertenecer a los hostnames loopback y puertos configurados o al origin exacto opcional `APP_MAGICDNS_ORIGIN`. Origin debe coincidir exactamente con `APP_ALLOWED_ORIGINS` o ese origin MagicDNS; `null`, duplicados y valores malformados se rechazan. Referer, cuando aparece, debe tener un origen permitido. Las peticiones marcadas como `cross-site` se rechazan. El acceso opcional mediante Tailscale Serve termina HTTPS antes de Vite y conserva el proxy del mismo origen hacia la API. La publicación requiere `APP_ACCESS_TOKEN` y mantiene CORS restringido.

La procedencia del navegador y la credencial se comprueban por separado. Con `APP_ACCESS_TOKEN`, Vite solicita HTTP Basic antes de servir la web y la API valida Basic o Bearer antes del parseo del cuerpo. El cliente de automatización puede omitir las cabeceras de procedencia y enviar su credencial Bearer. Solo `/health` queda exento de autenticación.

Después de validar la procedencia, un controlador en memoria admite como máximo `API_MAX_INFLIGHT_REQUESTS` solicitudes normales por proceso (por defecto 96, rango 1–128). No mantiene cola: cuando se alcanza el máximo, responde `503 API_OVERLOADED` con `Retry-After: 1` antes del parseo del cuerpo y de la lógica de negocio. `/health` y `/ready` no consumen plazas, aunque sí pasan por la validación de procedencia. La plaza se conserva mientras el trabajo de la ruta siga ejecutándose y se libera de forma idempotente al terminar la respuesta o al cerrar una petición con el cuerpo incompleto. Este límite de capacidad no identifica procesos, no es autenticación ni rate limit por cliente y no protege frente a malware con los mismos permisos de usuario. La API conserva el límite de cuerpo de 1 MiB y el plazo de 30 segundos para recibir una petición completa, y aplica un timeout de inactividad del socket de 30 segundos. Si el cliente cancela o vence uno de esos límites con el cuerpo incompleto, la plaza se libera; cuando el cuerpo ya llegó, la plaza permanece ocupada hasta que termina el trabajo del controlador, aunque el cliente se haya desconectado. Los controles específicos de Ollama y búsqueda web siguen siendo independientes.

### Actores y límites de confianza

| Actor | Controles | Límite/riesgo residual |
|---|---|---|
| Sitio remoto en el mismo navegador | Host, Origin, Referer, Fetch Metadata y CSP | Un origen permitido comprometido forma parte de la base de confianza |
| Origen local no autorizado | Allowlist exacta de hosts/puertos y orígenes; se rechazan aliases arbitrarios | No hay identidad de proceso local; DNS/Host externos no pueden suplantar un Host aceptado |
| Dispositivo LAN | API y Vite ligados a loopback por defecto | Túneles o cambios del operador pueden ampliar el acceso |
| Proceso local/malware | Validación de entradas y permisos de ficheros | No protege frente a código con los mismos permisos del usuario |
| Dependencia comprometida | Acciones SHA, auditoría npm y Gitleaks por digest en contenedor aislado | Ningún escáner garantiza ausencia de vulnerabilidades |

## Componentes

| Componente | Responsabilidad | Límite principal |
|---|---|---|
| Frontend | Dashboard, formularios, gráficos, chat y confirmaciones | No guarda credenciales ni llama directamente a Actual/Ollama/SearXNG. |
| Backend | Validación, ámbito, permisos, límites, cálculo coordinado y persistencia | Escucha en loopback por defecto. |
| Privacy Gateway | Evalúa confidencialidad, confianza, procedencia, destino y finalidad antes de cada salida con contenido | Deniega por defecto; no garantiza anonimización ni sustituye la minimización. |
| AI Provider Registry | Registra adaptadores de Ollama, OpenAI y Chat Completions, expone capacidades implementadas y exige selección explícita sin proveedor por defecto | No implica fallback ni equivalencia de privacidad/capacidades. |
| packages/app-config | Validación de configuración compartida entre API y herramientas web | No depende de capas de aplicación ni de servicios. |
| packages/finance-core | Contratos de dominio y cálculos financieros deterministas | No conoce SDK ni transporte del proveedor. |
| packages/statement-import | Análisis determinista de CSV y OFX compartido por frontend y API | No depende de workspaces de aplicación ni accede al libro. |
| services/actual-adapter | Inicializar @actual-app/api, abrir presupuesto y adaptar estructuras/errores | Único paquete runtime que importa el SDK. |
| Actual Budget | Fuente de verdad de cuentas, categorías, presupuestos y movimientos | No se modifica SQLite ni archivos internos directamente. |
| Estado propio | Preferencias, planificación, revisiones, alertas, patrimonio y metadata documental | No duplica movimientos; cada almacén se inventaría en backup. |
| Asistente financiero | Explicación cualitativa de agregados calculados por backend | No recibe herramientas, filas de movimientos ni permisos de escritura. |
| Investigación web | Buscar el texto explícito aprobado por el usuario y devolver fuentes acotadas | Una única herramienta backend; sin contexto financiero, navegación general ni fetch arbitrario de páginas. |
| Ollama | Generación local y explicación de contexto financiero compacto | Solo loopback; el modelo no recibe herramientas financieras ni acceso directo a red. |
| Chat Completions | Adaptador configurable para preguntas públicas y selección personal revisada | URL, clave y modelos por proveedor en el backend. La previsualización identifica el destino de cada selección; el diagnóstico expone identificador, host y metadatos de los modelos, no la clave. |
| OpenAI Responses API | Generación de texto para pregunta pública/sintética confirmada o selección personal revisada | Endpoint fijo; el chat general no adjunta el presupuesto. La selección personal separada solo recibe el contenido revisado y autorizado; no adjunta documentos, estado de proyecto ni credenciales distintas de la clave del adaptador. |
| SearXNG | Adaptador de búsqueda configurado por el operador | Local loopback o remoto HTTPS; puede remitir la consulta a motores upstream. |
| MCP | Herramientas revisadas para clientes locales | Transporte stdio, solo lectura y denegación por defecto; el operador concede nombres exactos de herramientas. El cliente puede reenviar las respuestas a un proveedor externo. |

## Fuente de verdad y dominio financiero

Actual Budget conserva la fuente de verdad. services/api depende de BudgetRepository y de contratos neutrales declarados en finance-core. El adaptador traduce tipos y errores específicos de Actual; los scripts operativos son excepciones documentadas. La configuración neutral compartida vive en app-config y no depende de la API. La suite de conformidad permite probar otro proveedor sin sustituir automáticamente el libro de datos.

Los cálculos se realizan con importes en unidades menores enteras. Las monedas distintas no se suman sin conversión local explícita y fechada; los datos desconocidos permanecen desconocidos, no se convierten en cero.

## Flujos de datos de IA

### Clasificación y política de salida

Cada segmento transporta dos ejes independientes: confidencialidad (`public`, `synthetic`, `personal`, `financial`, `restricted`) y confianza (`trusted`/`untrusted`), junto con su procedencia y finalidad. Una clasificación ausente se trata como privada. Las transformaciones heredan la clasificación más restrictiva de sus fuentes; un resumen o una seudonimización no convierten datos financieros en públicos. El contenido externo o extraído nunca adquiere confianza por haber sido procesado.

Los módulos `privacy-context.ts` y `privacy-gateway.ts` complementan esa política: el constructor de contexto hereda la clasificación de mayor sensibilidad y conserva la confianza y los orígenes ascendentes; el gateway exige autorización backend explícita para salidas remotas y ejecuta la evaluación antes de continuar. La ruta `POST /api/v1/assistant/sharing` usa la finalidad `reviewed-selection` y una autorización de un solo uso. La clasificación financiera se conserva. El chat general no admite esta autorización.

El módulo `services/api/src/privacy-policy.ts` aplica una política de salida antes de las inferencias locales y las salidas remotas. Los secretos se bloquean para cualquier modelo. Las fuentes internas financieras/documentales/configuración no pueden reclasificarse como públicas. El chat general remoto solo admite entradas de usuario públicas o sintéticas confirmadas que superen comprobaciones adicionales de identificadores y secretos. La opción independiente Compartir mis datos admite una selección financiera preparada por el backend, que conserva su clasificación y precisa una autorización explícita de un solo uso ligada a su contenido y destino. Esta capa es un gate, no un servicio de anonimización; no promete detección completa.

### Selección de proveedor y modelo

No existe proveedor ni modelo predeterminado en la interfaz. `GET /api/v1/assistant/status` enumera proveedores, modelos configurados y capacidades por modelo sin realizar llamadas de diagnóstico a servicios externos. En conexiones remotas, `configured` indica modelo permitido y clave disponible; `available` indica que la aplicación ha aceptado una respuesta durante el proceso actual, no su propósito, exactitud ni una prueba de conectividad en tiempo real. En Ollama, `available` indica que se ha detectado el modelo local; no confirma que genere texto. La ruta de chat exige `provider` y `model` explícitos; el backend comprueba el modelo contra la allowlist de configuración y no hay fallback. Ollama procesa análisis financiero local con su modelo configurado. En el chat general externo solo se acepta una pregunta pública confirmada y esa ruta no consulta repositorios, Actual ni `finance-core`. La selección personal usa una ruta y autorización distintas. Los adaptadores comparten un contrato de texto. El adaptador de Chat Completions admite streaming, salida estructurada y propuestas de herramientas según las capacidades que declara el operador para cada modelo; el estado no acredita una comprobación independiente de esas capacidades. El backend valida los esquemas y no ejecuta las propuestas automáticamente. Los flujos locales de asistente financiero, planificación, clasificación, inteligencia e investigación se despachan mediante operaciones tipadas del registro. El registro aplica la allowlist por tarea y no ofrece fallback; cada operación local delega en el adaptador Ollama, donde siguen aplicándose los controles de contexto, cancelación y Privacy Gateway.

### Chat financiero

1. API valida periodo, divisa y ámbito global de cuentas.
2. Backend obtiene los movimientos mediante el adaptador.
3. finance-core calcula los agregados.
4. La API construye un contexto compacto y limitado y lo etiqueta como financiero; la pregunta se etiqueta como dato de usuario no confiable.
5. Privacy Gateway permite el destino local y bloquea credenciales/secretos antes de la llamada.
6. El modelo devuelve una explicación cualitativa; la UI presenta los importes autoritativos por separado.

El chat local no tiene herramientas. No puede consultar datos adicionales, navegar, escribir movimientos ni cambiar presupuestos. La disponibilidad de Ollama no condiciona las demás funciones financieras.

### Evidencia interna de solo lectura

La [composición del informe de Resumen](../services/api/src/summary-report.ts) reutiliza finance-core y calcula la cobertura a partir de movimientos ya acotados por la API. No resuelve permisos, no lee el libro y no cambia el contrato del informe.

La [proyección de resumen](../services/api/src/local-summary-evidence.ts) recoge resultados ya calculados por finance-core a partir de Actual Budget. Conserva el origen, el periodo y su cobertura no verificada, la divisa, la unidad y los recuentos de conversiones pendientes y traspasos excluidos. Distingue un cero observado de la falta de observaciones. Si faltan conversiones o hay entradas pendientes de clasificar, no presenta los totales como evidencia. En un periodo abierto, los importes disponibles siguen siendo observados, no proyecciones ni confirmación de cobertura completa.

La proyección no lee el libro, no expone cuentas, categorías ni movimientos y conserva la clasificación financiera. No está conectada a rutas, MCP o modelos. Cualquier uso futuro debe resolver el ámbito y validar el permiso de lectura antes de acceder a los datos; la proyección por sí sola no concede un permiso ni autoriza su envío.

El [catálogo financiero interno](../services/api/src/local-financial-tool-catalog.ts) admite una operación versionada de resumen observado. Solo proyecta un informe ya calculado; la selección de la operación no admite periodos ni cuentas alternativos. No hay acceso al catálogo desde el Asistente, MCP o un proveedor.

### Pregunta pública a un proveedor externo

1. La interfaz exige que la persona seleccione proveedor y modelo y confirme que la pregunta solo contiene información pública/sintética.
2. El backend recibe únicamente proveedor, modelo, confirmación y pregunta; no recibe mes, ámbito de cuentas ni adjuntos en esta ruta. El adaptador añade directrices fijas del backend, que también pasan por Privacy Gateway.
3. La ruta no invoca `BudgetRepository`, Actual, `finance-core` ni estado propio.
4. Privacy Gateway exige confidencialidad pública/sintética, confianza/procedencia declaradas y comprobaciones de secretos/identificadores antes de contactar el proveedor.
5. El chat usa Responses API con `store:false` para OpenAI o el destino HTTPS de Chat Completions configurado para cada proveedor adicional. Solicita texto sin herramientas ni streaming. La conexión se valida en la primera petición explícita, no al abrir la pantalla.
6. Se devuelve texto/uso del proveedor; no se persiste ni se registra el prompt/respuesta.

`store:false` no es una garantía de retención cero. La política de datos del proveedor y sus condiciones vigentes siguen aplicando.

### Selección personal revisada

**Compartir mis datos** usa `POST /api/v1/assistant/sharing` de forma independiente del chat general. Permite redactar una consulta personal sin leer Actual o preparar los totales y campos elegidos del periodo y cuentas autorizados. La API construye en local el contenido exacto, identifica el proveedor, el modelo y el destino y devuelve una previsualización sin llamar al modelo. Al confirmar, comprueba una autorización de un solo uso ligada al contenido, destino, selección y contexto activo del presupuesto. Si cambia el contenido, la selección o el presupuesto, se exige una revisión nueva. El permiso no autoriza herramientas, búsqueda, lectura adicional ni escritura en Actual. Los secretos se bloquean; la selección conserva su clasificación financiera y no se reclasifica como pública. Véase [Compartir mis datos](privacy.md#compartir-mis-datos).

### Investigación web independiente (#84)

La preparación opcional usa `POST /api/v1/assistant/chat` con `intent: "web-search-draft"`, `question`, `provider` y `model`. El esquema remoto exige además `publicDataConfirmed: true`. La tarea `public-assistant` con propósito `public-search-draft` emplea el registro de modelos, Privacy Gateway y la cuota remota del chat. El adaptador usa salida estructurada cuando está verificada y texto en los demás casos. Valida longitud, caracteres y patrones sensibles antes de devolver `data.suggestion`. La propuesta no contiene permisos de ejecución y un error no activa otro modelo.

La investigación se ejecuta por separado mediante `POST /api/v1/assistant/web-search`. La tarea `web-research` se mantiene reservada a Ollama local.

1. La persona abre el panel de búsqueda, escribe la consulta y marca un consentimiento explícito para esa petición.
2. El frontend envía solo la consulta autorizada, modo general/fiscal y, en modo fiscal, jurisdicción, materia, ejercicio fiscal, año de presentación y fecha de referencia.
3. La API valida el consentimiento, la consulta y el destino; Privacy Gateway bloquea identificadores/secretos y señales de divulgación privada antes de la salida. No llama a repository ni consulta cuentas, movimientos, saldos, categorías u objetivos.
4. Ollama recibe la consulta y una única definición fija de herramienta web_search. El backend exige que el modelo llame exactamente a esa herramienta una vez y que el argumento query coincida byte por byte con la consulta aprobada.
5. El backend ejecuta el proveedor SearXNG configurado, valida su destino, limita tiempo y respuesta, rechaza redirecciones y filtra enlaces/resúmenes. Solo los resultados acotados se devuelven como contenido no confiable.
6. Ollama realiza una segunda inferencia sin herramientas para sintetizar hallazgos y referencias [S1], [S2], etc. La UI presenta los enlaces originales para revisión humana.

El modelo no recibe red general, navegador, shell, filesystem, API interna, herramientas MCP arbitrarias ni acceso a la cuenta financiera. Tras la búsqueda, el backend puede recuperar hasta tres documentos oficiales desde una allowlist cerrada de hosts HTTPS: valida DNS público, fija la IP resuelta, rechaza redirects, limita tiempo/tamaño y no envía cookies ni credenciales. Para normas BOE-A consulta metadatos y relaciones de legislación consolidada; para HTML/texto oficial extrae un fragmento en memoria. La recuperación no se ejecuta en hosts externos no oficiales y no persiste documentos ni extractos. El modelo recibe solo evidencia acotada y sigue sin herramientas en la segunda inferencia. El texto consolidado BOE es informativo y no resuelve derogaciones tácitas, reglas transitorias ni aplicación concreta.

## Límites de alcance

- No hay conexión bancaria automática.
- No hay asesoramiento profesional fiscal, de inversión o crédito.
- No se ejecutan pagos ni acciones externas a partir de resultados web.
- No se ejecuta código generado por el modelo.
- No hay navegación autónoma, scraping general ni JavaScript arbitrario.
- No hay telemetría de terceros por defecto.
- Los resultados web son externos y no confiables; la fecha del buscador no acredita por sí misma vigencia normativa.

## Inteligencia financiera

finance-core conserva los cálculos de flujo de caja, propuestas presupuestarias y reglas de alerta como funciones deterministas. La API resuelve el ámbito global, obtiene datos mediante el adaptador y aplica tasas locales. El saldo inicial de flujo de caja usa el saldo actual que Actual expone; no se denomina saldo bancario disponible si la fuente no proporciona esa semántica.

## Recursos y límites de IA local

- Disponibilidad de Ollama cacheada durante 5 segundos.
- Contexto compacto y JSON válido, con presupuesto de caracteres/tokens estimados.
- Hasta dos inferencias simultáneas y cuatro en cola por cliente.
- Cancelación y timeout propagados; sin reintentos automáticos.
- Métricas locales sin prompts, cuentas, categorías, movimientos ni importes.
- El modo web utiliza la cola limitada de Ollama y una búsqueda por petición; el endpoint tiene un rate limit local y un límite de resultados/bytes.

Con Ollama desactivado o no disponible, las funciones financieras deterministas continúan operativas. La búsqueda externa permanece deshabilitada salvo configuración explícita.


## Contexto activo y particionado por presupuesto

La API mantiene como máximo una sesión del SDK oficial de Actual activa. `GET /api/v1/budgets` enumera las entradas locales confirmadas por `getBudgets()`; las remotas se excluyen. La identidad usa `cloudFileId` para derivar una clave SHA-256 opaca. El Sync ID y el identificador local del SDK no se envían a la interfaz.

En la conexión inicial de una aplicación y caché completamente nuevas, `GET /api/v1/budgets/existing` consulta exclusivamente el mismo servidor local configurado con contraseña y usuario único y contrasta su inventario autenticado con el del SDK. Devuelve nombres, claves opacas y estado de cifrado, sin descargar datos. La previsualización y confirmación de conexión consumen una autorización de un solo uso, vinculada a la identidad del archivo y grupo de sincronización. Una conexión confirmada verifica una descarga independiente y otra en la caché activa antes de publicar la selección y su partición nueva. La marca persistente distingue una conexión de una creación inicial y registra el identificador local comprobado y la moneda nativa observada. Si la moneda no está configurada, permanece desconocida; no se sustituye por una preferencia de análisis. El directorio local debe contener únicamente la identidad comprobada. Las operaciones pendientes o inconsistentes impiden la activación automática o una nueva conexión. Al reiniciar, solo se permite reabrir de forma explícita la identidad local verificada, sin recurrir a una descarga alternativa si falta o difiere la caché. La apertura válida mantiene la sincronización normal con el mismo servidor. No se adoptan datos globales anteriores ni se admiten presupuestos cifrados o ambigüedad de nombres.

La misma respuesta de presupuestos incluye `movementContext`, un identificador efímero de la activación del presupuesto (o `null` si no existe un contexto activo). Los clientes pueden incluirlo como `expectedMovementContext` en las solicitudes de previsualización y confirmación de extractos y traspasos. Si la activación ya no coincide o no puede verificarse, la API rechaza la solicitud antes de operar sobre el presupuesto o la bandeja de extractos. Volver a seleccionar el mismo presupuesto tras activar otro no recupera una revisión anterior. El identificador no es una credencial, no se guarda de forma persistente y no acredita que el usuario haya revisado una operación ni que una escritura sea idempotente.

`ACTUAL_DATA_DIR` queda reservado a la caché del SDK y `APP_STATE_DIR` almacena el estado propio en `budgets/<clave-opaca>/`. Los controladores deben resolver el directorio activo en cada petición, no al registrarse. Cada partición aloja los almacenes JSON propios y los justificantes locales; Actual sigue siendo la única fuente de verdad de movimientos, cuentas y categorías.

Un cambio de presupuesto adquiere el bloqueo exclusivo del controlador de admisión, impide nuevas operaciones normales y espera a que terminen las ya admitidas. Después cierra la sesión anterior, crea la nueva sesión y verifica que Actual confirma el presupuesto solicitado. La migración heredada se ejecuta solo después de esa verificación. Si la carga falla, se intenta reabrir el contexto anterior; si no puede verificarse, el backend permanece sin presupuesto activo y rechaza las rutas financieras.

La migración copia el estado global legado a una sola partición, conserva el origen y registra la propiedad en `.legacy-state-owner.json`. La instalación de particiones sin marcador y los marcadores inconsistentes se rechazan. El backup v4 inventaría por separado el estado global y las particiones y registra la identidad de la imagen endurecida. La recuperación selectiva de copias v3 o v4 autenticadas reemplaza únicamente una partición existente de la misma identidad y exige que la API esté detenida. Este particionado de estado no autoriza migrar ni arrancar versiones anteriores de Actual.
