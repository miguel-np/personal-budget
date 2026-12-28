# Privacidad y flujo de datos

## Principios

Personal Budget está diseñado para uso local-first. Actual Budget conserva la fuente de verdad de cuentas, categorías, presupuestos y movimientos. Los almacenes de Personal Budget contienen preferencias, planificación, revisiones, patrimonio y metadata documental; no duplican el libro de movimientos.

La aplicación no configura sincronización bancaria automática ni pide credenciales de acceso al banco. Los presupuestos locales de Actual se identifican internamente con una clave SHA-256 derivada del Sync ID; el identificador de Actual no se expone en la interfaz ni en respuestas públicas. Los datos reales no deben aparecer en fixtures, capturas, logs, issues ni pruebas automatizadas.

## Datos que se procesan localmente

- Transacciones, fechas, importes, divisas, descripciones, categorías y cuentas mediante el adaptador oficial de Actual.
- Agregados deterministas generados en backend/finance-core.
- Preferencias de ámbito/divisa, objetivos, compromisos, deudas introducidas manualmente y sus cambios de APR programados, revisiones, alertas y decisiones.
- Valoraciones manuales y metadata/binarios documentales privados.
- Preguntas y respuestas de asistentes locales, sin persistencia de conversaciones por defecto.

### Recuperación de extractos

Antes de confirmar una importación manual, el navegador conserva en el almacenamiento local una huella asociada al contexto, la cuenta y los registros normalizados, junto con un identificador aleatorio. Esto permite advertir de un envío incierto al reabrir el mismo extracto. La aplicación retira el marcador al confirmar el resultado. Si se pierde la respuesta, puede permanecer hasta una confirmación posterior o hasta borrar los datos del sitio. El marcador no forma parte de la copia cifrada. La API guarda por separado una huella con clave del conjunto de identificadores importados y la cuenta destino, junto con un identificador aleatorio. Este registro está en el estado del presupuesto y se incluye en su copia cifrada. Consulta los [límites de recuperación](transactions-and-imports.md).

Para determinar si el periodo sigue abierto, el navegador envía a la API local la diferencia en minutos entre su hora y UTC. Esta información solo interviene en la etiqueta temporal del informe.

## Qué sale del equipo

### Exportaciones iniciadas por el usuario

El calendario de amortización puede descargarse en CSV o XLSX mediante una acción explícita en el navegador. El archivo se crea localmente a partir de la simulación visible: no se realiza una nueva llamada a la API, no se modifica Actual ni el almacén local y no se envía el contenido a un proveedor externo. El archivo descargado puede contener nombres de deudas, importes, tipos y proyecciones introducidos por el usuario; una vez guardado, su ubicación, custodia y cualquier uso compartido quedan bajo el control del usuario. Estos archivos exportados no forman parte del backup cifrado de la aplicación.

Ollama procesa datos en loopback. Las búsquedas y el chat general externo no adjuntan datos del presupuesto. La opción independiente **Compartir mis datos** permite entregar una selección a OpenAI o a un proveedor compatible configurado.

### Clasificación y control de salida de IA

El backend dispone de una política de salida compartida en `services/api/src/privacy-policy.ts`. Es un control de autorización, no un anonimizador. Cada segmento declara confidencialidad (`public`, `synthetic`, `personal`, `financial` o `restricted`), confianza independiente (`trusted` o `untrusted`) y procedencia.

- La clasificación ausente se considera privada.
- Las tareas locales de planificación, clasificación y análisis financiero no adquieren permiso de salida por elegir un proveedor externo.
- El chat general remoto y los borradores exigen texto público o sintético. La selección personal sigue clasificada como financiera, incluso después de resumirla.
- Los secretos y credenciales se bloquean antes de cualquier modelo, incluido Ollama.
- Las señales automáticas de PII y secretos son una defensa adicional. Una detección sin coincidencias no demuestra que el contenido sea anónimo ni que esté libre de información sensible.
- El contenido de usuario, OCR, documentos y resultados externos mantiene su etiqueta de no confiable; nunca puede convertirse en instrucciones privilegiadas.

El backend mantiene además un constructor de contexto que conserva la clasificación máxima y la confianza más restrictiva de las fuentes al derivar resúmenes o transformaciones. La procedencia original se conserva como linaje; cambiar una etiqueta superficial a `public` no elimina ese linaje. El Privacy Gateway exige autorización backend explícita para cada salida remota, además de superar la política de confidencialidad. Esta garantía estructural reduce errores de integración, pero no sustituye la revisión de los datos de entrada ni proporciona anonimización semántica.

Los consumidores locales de asistente, planificación, clasificación, inteligencia e investigación entran ahora por el registro de proveedores mediante operaciones tipadas. El registro decide si el proveedor puede ejecutar la tarea antes de llamar al adaptador; la operación local conserva la política de minimización y autorización propia de su flujo. La API y el gateway no conceden al modelo herramientas generales ni acceso arbitrario a datos o servicios.

La vista «Antes de enviar» muestra el texto exacto que se enviará, sin los espacios de los extremos, y lo que se adjunta o queda fuera. En toda consulta externa, editar la pregunta, cambiar de proveedor o modelo o volver a enviar requiere confirmar de nuevo. La búsqueda web tiene una vista propia y requiere su propia autorización.

### Compartir mis datos

En Asistente, selecciona un modelo externo configurado. Abre **Compartir mis datos**. Puedes escribir una consulta personal sin acceder a Actual o elegir cuentas abiertas de tu ámbito, fechas y una modalidad.

| Modalidad | Información del presupuesto que se incluye |
|---|---|
| Totales | Periodo, divisa, ingresos, gastos, ahorro, número de movimientos y recuento sin convertir |
| Fechas e importes | Fecha, importe en unidades menores y divisa nativa |
| Personalizada | Solo los campos marcados entre fecha, importe con divisa, categoría, beneficiario, notas, ID de cuenta e ID de movimiento |

En el detalle se elige un intervalo de hasta 100 registros en orden cronológico. Los importes y fechas pueden identificarte incluso sin nombres. Revisa las notas y referencias de terceros. Los límites de contexto pueden obligarte a reducir la selección. Los totales siguen las reglas del informe y no equivalen a sumar todas las filas de detalle, que pueden incluir transferencias.

**Revisar en local** prepara el mensaje, las instrucciones del sistema y la dirección del proveedor. Verifica también el modelo y las cantidades de registros. Puedes editar o descartar la revisión. Solo **Autorizar y enviar una vez** permite el envío. El servidor guarda en memoria una huella de la selección hasta cinco minutos y vuelve a comprobar el contenido al confirmar. Un cambio o una reutilización requiere otra revisión. Para selecciones del presupuesto, el servidor vuelve a comprobar el ámbito de cuentas tras preparar los registros y justo antes de autorizar el envío, aunque los importes seleccionados no hayan cambiado. Un cambio efectivo del ámbito desde Ajustes invalida las revisiones anteriores de esta instancia, incluso si luego recuperas el ámbito original. Reordenar las mismas cuentas no modifica el ámbito. La comprobación no se envía al proveedor. Cancelar después de iniciar el envío no retira lo recibido. Si falla la conexión, comprueba el estado antes de decidir si repites la operación.

La detección de secretos también se aplica a esta ruta. No pegues claves ni contraseñas. Los proveedores pueden cobrar y conservar datos según sus condiciones. La aplicación no puede retirar información ya entregada.

**Privacidad y actividad de IA y MCP** muestra hasta 20 solicitudes recientes de chat, selección personal, planes y búsqueda en memoria del servidor. Se muestran hora, acción, proveedor y estado HTTP. No es un comprobante de entrega ni un historial completo. El panel también lee los permisos y la última llamada de los perfiles MCP gestionados del usuario del sistema que ejecuta la API. Los procesos clásicos o de otro usuario no aparecen.

Los borradores se separan por proveedor. El permiso para una consulta web solo acepta un segmento de texto de usuario. El permiso de chat general remoto solo admite la pregunta pública original y directrices del backend. Los permisos no son intercambiables. Un proveedor compatible puede operar como intermediario y reenviar la consulta a otro servicio. Comprueba los operadores, las políticas de retención y los límites antes de configurar el destino.

El adaptador OpenAI usa Responses API con `store:false`; esto desactiva el almacenamiento de respuesta que controla ese parámetro, pero no garantiza retención cero ni elimina el tratamiento necesario para prestar el servicio. Revisa las condiciones y opciones de retención vigentes del proveedor antes de configurar la clave.

### Búsqueda web explícita (#84)

El borrador opcional usa un tema público independiente. El modelo elegido recibe ese tema y las instrucciones fijas de redacción. Los envíos remotos requieren confirmación por petición y comparten la cuota del chat público. El borrador se muestra como texto sin ejecutar herramientas. Aplicarlo retira el consentimiento anterior del buscador. Los campos fiscales, documentos y resultados de investigación quedan fuera de la redacción, incluso al usar un proveedor remoto.

La investigación web es un flujo independiente y desactivado por defecto (WEB_SEARCH_ENABLED=false). Para cada búsqueda, el usuario debe marcar el consentimiento en la interfaz. Antes de enviarla, el backend aplica la política de salida a la consulta exacta; bloquea credenciales e identificadores de alta confianza y señales explícitas de divulgación financiera personal. El proveedor configurado recibe únicamente el texto exacto aprobado.

No se adjuntan conversaciones, preguntas del chat financiero, movimientos, cuentas, importes, categorías, objetivos, compromisos ni agregados. La síntesis se realiza con Ollama local a partir de resultados de búsqueda acotados. Las respuestas y consultas no se guardan como historial y los logs no registran la consulta ni los fragmentos.

La aceptación operativa de búsqueda se ejecuta desde el equipo del operador hacia la API de `127.0.0.1`, con consultas públicas fijas. No se necesita publicar la API ni configurar credenciales de despliegue. La variante [aislada](web-search.md#aceptación-con-una-api-aislada) comprueba las peticiones que prepara Node y busca consultas en las líneas de la API. Conserva solo contadores de esos controles. Hay que revisar manualmente el tráfico recibido y los registros de ambos servicios antes de dar por aceptada la privacidad.

El proveedor por defecto es una instancia SearXNG configurada por el operador:
- **SearXNG local:** puede ejecutarse en loopback. Aunque se autohospede, SearXNG puede remitir la consulta a motores upstream según sus preferencias, configuración y motores habilitados.
- **SearXNG remoto:** solo se admite mediante HTTPS. El operador debe revisar la política del servicio y las condiciones de sus motores upstream.

La consulta puede ser visible para SearXNG y para sus motores upstream. Estos servicios pueden observar la IP pública de salida del servidor SearXNG y los términos buscados. El usuario debe revisar la configuración de esos proveedores antes de habilitar la función. Los enlaces de los resultados abren el sitio original cuando el usuario lo decide; la API no descarga páginas arbitrarias.

En el modo fiscal, los filtros seleccionables agrupan dominios institucionales (AEAT, BOE, Hacienda, Seguridad Social, Xunta/DOG, CNMV y Banco de España), pero la clasificación oficial y la recuperación server-side requieren coincidencia exacta con una lista separada de hosts aprobados. No se confía automáticamente en todos los subdominios. La lista actual incluye, entre otros, `sede.agenciatributaria.gob.es`, `www.boe.es`, las sedes DGT/TEAC, `sede.seg-social.gob.es`, los hosts oficiales de Xunta/Lex.gal, CNMV y Banco de España. El DOG se localiza en su edición electrónica servida desde la ruta oficial de la Xunta, no mediante un hostname independiente no verificado. Los documentos HTML/texto admitidos se recuperan y extraen en memoria; las referencias BOE-A consultan además metadatos y relaciones de la API oficial de legislación consolidada. Los campos fiscales obligatorios y opcionales introducidos por el usuario (jurisdicción, materia, ejercicios, fecha de referencia y, opcionalmente, comunidad autónoma, municipio, tipo de contribuyente y fecha del hecho) solo se envían a Ollama local para contextualizar la síntesis. No se añaden al texto exacto que recibe SearXNG ni a las solicitudes a organismos oficiales. No se infiere ni utiliza información del presupuesto; el usuario no debe incluir NIF, nombres, datos de contacto ni identificadores personales. `referenceDate` evalúa metadatos temporales BOE; `eventDate` representa el hecho investigado y puede diferir.

La aplicación no persiste consultas, documentos ni extractos. El texto consolidado BOE es informativo y las marcas de estado no certifican vigencia aplicable, derogaciones tácitas, reglas transitorias ni circunstancias individuales. PDF y otros formatos no admitidos no se interpretan.

### MCP y clientes externos

El servidor MCP utiliza transporte stdio local y **no entrega datos financieros por defecto**. En el arranque clásico, el proceso solo publica y ejecuta las herramientas incluidas expresamente en `PERSONAL_BUDGET_MCP_ALLOWED_TOOLS`; una configuración ausente o vacía no autoriza herramientas ni prompts. Esta lista se configura en el entorno del proceso lanzado por el cliente MCP, no debe confundirse con un permiso de red.

Autorizar una herramienta permite que su respuesta financiera llegue al cliente que la invoca. El cliente puede utilizar un modelo local o reenviar la información a un proveedor remoto; Personal Budget no puede observar ni imponer el tratamiento posterior. Antes de conceder permisos, revisa el cliente, el modelo y su proveedor, y limita la lista a las herramientas necesarias. Eliminar la variable y reiniciar el cliente revoca nuevas entregas, pero no recupera datos ya transmitidos.

### Consultas estadísticas en Informes

La consulta al INE o a Eurostat requiere autorizar cada comparación por separado. No comparte permisos con el chat, «Compartir mis datos» ni la búsqueda web. No se envían presupuestos, cuentas, movimientos, categorías, importes ni el mes elegido en la interfaz.

- **INE:** se pide la serie mensual pública del índice elegido, de un [catálogo fijo](economic-data-gateway.md), con una ventana fija de 36 observaciones. La aplicación comprueba primero los datos locales. Si no puede comparar, no consulta al INE. La categoría, las fechas exactas de comparación y los cálculos del presupuesto se quedan en el equipo.
- **Eurostat:** se piden las series públicas de los países elegidos entre España, Francia y Portugal; el mes se selecciona en local dentro del archivo de 2023–2025. No accede a Actual Budget. El archivo no muestra inflación actual ni el nivel de precios entre países; su disponibilidad con Eurostat está pendiente de confirmación.

Los organismos reciben la solicitud pública y pueden conocer la IP de salida. Consulta la [guía de fuentes estadísticas oficiales](economic-data-gateway.md) para conocer las series admitidas, la cobertura y los límites de cada fuente.

### Otras conexiones externas
El [cliente de integraciones MCP](external-mcp.md) aislado admite consultas manuales con argumentos públicos. El servidor elegido recibe la IP, los metadatos de protocolo y, si se configura, su credencial. No hay acceso a Actual ni al Asistente. El operador revisa los argumentos antes de enviarlos y debe excluir datos privados. El catálogo remoto queda almacenado localmente y se considera no confiable.

El software puede establecer conexiones para descargar dependencias, imágenes de contenedor, actualizaciones y modelos. Revisa los endpoints y motores upstream que configures. Una garantía más fuerte requiere firewall con política de salida restringida después de instalar dependencias y modelos.


### Cobertura de datos y sincronización

El asistente de configuración consulta metadatos del presupuesto activo, cuentas y movimientos mediante el adaptador oficial de Actual. La marca temporal de sincronización es volátil: representa una llamada de sync de Personal Budget completada durante la ejecución actual, no se presenta como fecha de sincronización bancaria ni se conserva como historial. La aplicación no mantiene un registro histórico global de extractos/importaciones.

La [decisión de ámbito y privacidad de AI Workspace](decisions/0005-ai-workspace-privacy.md) distingue las garantías vigentes del trabajo pendiente. No concede por sí misma permiso de salida. La selección personal voluntaria tiene su propia autorización en [Compartir mis datos](#compartir-mis-datos).

## Asistente financiero y privacidad

El chat financiero calcula agregados en el backend y envía a Ollama local solo el contexto mínimo previsto. No envía descripciones, notas ni filas completas de movimientos. Antes de cada inferencia se clasifica la pregunta y el agregado como segmentos personal/financiero; la política bloquea secretos y credenciales. Sus cálculos numéricos permanecen en finance-core y el modelo no tiene herramientas ni permisos de escritura.

El flujo de búsqueda web no reutiliza este contexto financiero. Son endpoints y contratos separados. La búsqueda examina únicamente la consulta aprobada; no recibe agregados, historial del chat ni contexto de proyecto.

## Historial y logs

No se persisten conversaciones ni historial de navegación por defecto. Los logs operativos excluyen textos completos de movimientos, saldos, mensajes de usuario, consultas, resultados, tokens y contraseñas. La telemetría local de inferencia registra únicamente métricas no sensibles (duración, espera, resultado y presupuesto de contexto).

## Backup y datos locales

El backup cifrado unificado usa el esquema v4: contiene el volumen de Actual, el estado global aún no particionado y las particiones independientes de cada presupuesto local. Cada partición incluye los diez almacenes JSON permitidos, los binarios documentales y un marcador de identidad opaco; el manifiesto registra la imagen endurecida aprobada, su plataforma, y los tamaños y SHA-256 de los ficheros de estado y documentos inventariados de Personal Budget. La restauración completa exige esa misma identidad y plataforma. La recuperación selectiva de una partición existente admite copias v3 y v4 autenticadas sin sustituir el volumen de Actual ni afectar a otras particiones. Las copias v1/v2 se conservan, pero no se admiten para restauración. La clave AES se conserva separada del archivo cifrado. El volumen completo de Actual puede contener sus datos internos de autenticación; la copia es información sensible y no debe compartirse. No incluye el archivo privado `.env` ni la clave de cifrado de las copias.

La exportación portable es diferente: es una instantánea legible seleccionable, no un backup restaurable. No contiene secretos ni claves.

## Acceso desde navegador y límites locales

El frontend compilado aplica una CSP desde el servidor Vite Preview: scripts, hojas de estilo y conexiones quedan limitados al mismo origen; imágenes/fuentes admiten solo los esquemas locales necesarios; se bloquean objetos, framing y formularios externos. Los atributos de estilo inline solo se permiten mediante `style-src-attr` para anchos dinámicos de barras de progreso; los scripts y elementos de estilo inline siguen bloqueados. Ni Helmet en la API ni Vite Preview emiten HSTS para HTTP loopback. El servidor de Preview y el servidor de desarrollo aceptan hosts loopback explícitos y no habilitan CORS genérico.

La API valida Host, Origin, Referer y Fetch Metadata antes de analizar el cuerpo o ejecutar una ruta. Los orígenes de navegador se comparan exactamente con `APP_ALLOWED_ORIGINS`; hosts externos, orígenes `null`, duplicados y peticiones marcadas `cross-site` se rechazan. Se admiten peticiones sin metadatos de navegador para herramientas locales, por lo que esta protección no sustituye autenticación.

La aplicación no está aislada frente a malware, extensiones privilegiadas ni procesos que ya puedan ejecutarse con los permisos de la cuenta del usuario. El carácter local no equivale a una frontera entre usuarios o procesos. No se debe exponer el runtime a la LAN o Internet.

## Límites

La política de salida no garantiza anonimización ni detección completa: los patrones automáticos pueden producir falsos positivos y falsos negativos, y no interpretan todo el contexto semántico de documentos o imágenes. No se debe marcar manualmente un contexto como público solo porque se hayan quitado nombres o identificadores.

«Local» no equivale a «cifrado automáticamente». Los ficheros locales pueden ser leídos por otros procesos o usuarios con acceso al sistema. Protege la cuenta del sistema operativo y el disco, conserva la clave de backup en un lugar seguro y revisa las políticas de Docker Desktop, Windows, WSL y los proveedores de modelos/búsqueda.

Para ampliar el selector de Ollama, define `OLLAMA_MODELS=modelo-a:1,modelo-b:2` (hasta doce identificadores distintos) y reinicia. Se comprueba cada opción local y se exige selección explícita. OLLAMA_MODEL conserva su función en tareas guiadas. No se infieren capacidades avanzadas del nombre.

El catálogo de análisis privado admite hasta cuatro operaciones distintas por plan. summary muestra ingresos, gastos y ahorro, spending solo el gasto, trend los importes de los dos periodos y el gasto actual menos el anterior, si ambos son comparables y reduce-spending-10 simula reducir un 10 % los gastos positivos redondeando a la unidad monetaria menor. Son lecturas sobre resúmenes ya calculados. No conceden acceso a cuentas ni permiten guardar cambios. La diferencia conserva el signo y no se ajusta por número de días ni presupone que los periodos sean equivalentes.

El análisis opcional de Ollama usa entre dos y cuatro turnos. El primero selecciona operaciones, los intermedios pueden pedir otros cálculos y el último elige referencias a la evidencia local o se abstiene. El servidor redacta la respuesta usando solo importes calculados; nunca muestra texto ni cifras propuestos por el modelo en este flujo. «Ver evidencia» lleva al cálculo citado. Si hay actividad registrada, desde la evidencia puedes revisar los movimientos de esas fechas en otra pestaña con las cuentas guardadas en ese momento. La lista puede incluir traspasos u operaciones excluidas del cálculo. Cuando una categoría tiene un enlace, este abre sus movimientos en ese mismo periodo. El identificador de categoría se usa solo para esa navegación local: no se incluye en el contexto de Ollama ni en los informes exportados. Las referencias solo valen para esa consulta, no incluyen datos de la cuenta y no se guardan automáticamente. Si eliges «Descargar o imprimir cifras citadas», el CSV y la vista de impresión incluyen las referencias, los valores, sus periodos y el ámbito general del cálculo (todas las cuentas abiertas o cuentas seleccionadas, incluido un filtro local). Si el ámbito efectivo no está indicado, así aparece en ambos formatos. Pueden incluir nombres de categorías. El navegador permite guardar la vista como PDF. Si está disponible, los dos formatos indican cuándo se calcularon las cifras en el dispositivo (UTC). No es la fecha de actualización de los movimientos ni la de exportación. Si se cita una referencia mensual, ambos formatos conservan los avisos sobre el historial corto o los ingresos no positivos, cuando corresponden. No incluye nombres ni identificadores de cuentas, movimientos ni el texto de la consulta. Contiene cifras privadas; revisa con quién lo compartes. Un plan inválido termina la ejecución y las referencias inválidas devuelven un aviso de falta de evidencia. La aplicación no guarda ni reenvía los resultados automáticamente.

En Asistente, elige Ollama y un modelo disponible, revisa las cuentas guardadas y el periodo que aparece antes de la consulta, escribe la pregunta y activa «Análisis libre local» para esa consulta. La respuesta muestra las cuentas, los periodos y las cifras calculadas. Cancelar descarta la respuesta pendiente y conserva tu pregunta.

El análisis libre comprueba que la comparación preceda al periodo actual antes de consultar datos. El permiso distingue ambas lecturas y se revoca al cancelar la ejecución.

Antes de enviar cada turno de análisis a Ollama, incluso tras esperar en cola, se vuelven a comprobar la instalación local del modelo y el permiso vigente. Las preferencias de divisa y ámbito se consultan después de las cuentas. Si el ámbito o la divisa observados ya no coinciden al enviar o devolver los cálculos, vuelve a iniciar el análisis. Las ejecuciones privadas no comparten inferencias pendientes.

Las ocho operaciones de análisis usan un inventario interno versionado para validar los planes, describir las operaciones al modelo y comprobar cada resultado. La simulación del 10 % no guarda cambios. El inventario no amplía los permisos de MCP.

El análisis privado admite de dos a cuatro turnos (AI_ANALYSIS_MAX_TURNS), hasta cuatro operaciones distintas y 256 tokens de salida por turno. El límite conjunto es de 50 000 filas, 50 000 apuntes normalizados, 32 KiB de contenido de entrada serializado y 60 segundos. Las peticiones repetidas o excesivas de operaciones dejan un resultado parcial.

«Continuar el análisis local anterior» incluye la última pregunta y los nombres de las operaciones en una nueva consulta a Ollama. El servidor comprueba una huella de un solo uso durante cinco minutos. Cambiar de modelo, proveedor, periodo o ámbito descarta la opción. Los importes se calculan de nuevo.

### Plan público y ejecución local

Con un modelo de OpenAI o de un proveedor compatible configurado, despliega la opción de plan público. Elige un objetivo entre gasto, tendencia y recorte hipotético del 10 %. La previsualización se prepara sin llamar al proveedor seleccionado. Muestra el cuerpo JSON del envío, sin cabeceras ni credenciales. Al confirmar, el servidor comprueba que la vista previa corresponde al objetivo, al modelo y al contenido que enviará. La confirmación solo se puede usar una vez y caduca a los cinco minutos. Si deja de estar disponible, revisa el contenido de nuevo. El proveedor conoce el objetivo elegido y recibe los identificadores públicos de las operaciones. No recibe tu borrador ni el periodo. Pedir el plan al proveedor puede generar un coste de uso de la API. Si no se completa o dejas de esperar, revisa el contenido otra vez para confirmar un nuevo envío; cancelar no retira una solicitud ya enviada.

Revisa las operaciones propuestas, las fechas, las cuentas y la divisa antes de confirmar el cálculo local. En el mes en curso, un plan sin comparación incluye los días transcurridos hasta el día de la revisión. Si el plan incluye una comparación, los dos periodos abarcan el mismo número de días. Revisar el alcance no lee movimientos. Si el ámbito cambia, vuelve a revisarlo antes de calcular. Solo se admiten planes de versión 1 con hasta cuatro operaciones distintas y sin parámetros. La aplicación calcula las cifras sin enviar resultados, errores ni preguntas de seguimiento al proveedor. Los cálculos no implican asesoramiento del modelo sobre tus cifras. Si el proveedor devuelve un plan inválido, no hay reintento automático.

El catálogo también admite gasto por categorías (hasta diez), candidatos recurrentes, indicios de duplicados o pequeños cargos repetidos y una referencia mensual: mediana de ingresos menos mediana de gastos (si esta es negativa, se usa cero). La referencia solo se calcula con meses naturales cerrados y con movimientos observados en cada mes; no es una previsión de saldo. Un periodo corto puede limitar la detección de recurrencias. Los indicios y la referencia mensual requieren movimientos en la divisa del informe. Se admiten hasta cuatro operaciones por plan, sin entregar filas del libro al modelo. Las barras por categoría comparan solo importes positivos de las categorías mostradas; los importes cero y negativos se siguen mostrando por escrito.

El plan público admite conexiones compatibles con Chat Completions. La confirmación vincula el destino configurado y el cuerpo exacto de la petición. Si la receta no es válida, puedes elegir una plantilla local sin otro envío.

### Límite de respuesta para preguntas públicas

Puedes reducir el límite de salida de 512 a 256 o 128 tokens en OpenAI y conexiones compatibles. El cambio exige volver a confirmar la consulta y se restablece al cambiar de proveedor o modelo. Un límite bajo puede impedir que se complete la respuesta, especialmente con razonamiento. El límite no determina el precio final.

### Comprobar el esfuerzo de razonamiento de OpenAI

La comprobación envía únicamente un ejemplo sintético al modelo y nivel elegidos. La vista previa muestra el destino, el contenido y el máximo de salida; el envío puede tener coste. Antes de enviar una pregunta pública se muestra también el nivel elegido, si lo hay. Cada modelo conserva sus niveles comprobados durante una hora. Cambiar de nivel o perder su vigencia invalida la confirmación previa; no se reenvía ni se cambia de nivel automáticamente. Ninguno de estos pasos usa el presupuesto.

### Diagnóstico de conexiones compatibles

En «Capacidades del modelo», cada botón de prueba envía una sola solicitud sintética al modelo elegido. Solo aparecen funciones habilitadas por el operador. Cada prueba pide un máximo de 128 tokens y puede tener coste. El diagnóstico comprueba la terminación del flujo, el esquema de respuesta o una propuesta de función ficticia. No ejecuta la función ni concede acceso a las herramientas financieras.

En conexiones compatibles, el asistente distingue las funciones declaradas de las observadas en respuestas válidas durante la última hora. La observación se limita al modelo y la conexión, sin conceder permisos. Solo OpenAI admite los niveles de esfuerzo comprobados.
