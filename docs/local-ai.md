# Configuración de proveedores y modelos de IA

El asistente está diseñado para admitir distintos proveedores y modelos. No hay proveedor predeterminado ni cambio automático al fallar una consulta. La interfaz solo muestra las opciones que admite la versión instalada y la configuración del equipo. Los datos financieros se mantienen en local, independientemente de los proveedores configurados.

## Consultas locales y consultas externas

Las consultas financieras se ejecutan con un proveedor local. Las consultas externas solo admiten texto público o sintético con confirmación explícita. Los borradores de ambos flujos se mantienen separados mientras la pantalla está abierta. La lista muestra los proveedores disponibles según la configuración; elegir un modelo no le otorga nuevas capacidades ni permisos de salida.

La configuración rechaza endpoints remotos de Ollama. El modelo debe estar instalado antes de utilizar el asistente. Configura en `.env`: `AI_ENABLED=true`, `OLLAMA_MODEL`, `OLLAMA_BASE_URL=http://127.0.0.1:11434`, `OLLAMA_REQUEST_TIMEOUT_SECONDS=120` y `AI_MAX_CONTEXT_CHARS=4000`.

## Política de privacidad de contexto

Antes de inferir, el backend clasifica cada segmento por confidencialidad, confianza y procedencia mediante `services/api/src/privacy-policy.ts`. La clasificación ausente se trata como privada; los datos personales/financieros no salen a cloud y los secretos/credenciales se bloquean también para inferencia local. Los detectores de patrones son una defensa complementaria: no constituyen una garantía de anonimización ni sustituyen las etiquetas estructuradas.

La búsqueda web (#84) aplica el mismo gate a la consulta exacta aprobada antes de remitirla al proveedor externo. No incorpora contexto financiero ni documentos adjuntos.

Cada proveedor externo recibe la pregunta confirmada como pública/sintética junto con directrices internas fijas y no financieras del backend; ambos segmentos pasan por Privacy Gateway. No se envían agregados financieros, aunque se hayan resumido o seudonimizado. La confirmación del usuario y los detectores automáticos no garantizan que el texto sea anónimo; el usuario no debe introducir datos personales ni financieros.

## Selección y capacidades

- La interfaz exige elegir proveedor y modelo en cada consulta. No hay proveedor predeterminado ni fallback automático.
- Ollama muestra el modelo de `OLLAMA_MODEL` y las alternativas de `OLLAMA_MODELS` (hasta 12 identificadores adicionales). OpenAI solo ofrece los modelos enumerados en `OPENAI_MODEL` y `OPENAI_MODELS`.
- El backend rechaza modelos no incluidos en la lista configurada, aunque el navegador los envíe directamente.
- `GET /api/v1/assistant/status` informa de proveedores, modelos y capacidades sin elegir uno automáticamente. En OpenAI, `configured` significa que el modelo está en la allowlist y hay clave configurada; `available` significa que completó correctamente una petición en el proceso actual, no una garantía de conectividad en tiempo real. El endpoint de estado no sondea OpenAI.
- El desplegable «Capacidades del modelo» muestra lo que admite la opción seleccionada. Las capacidades se declaran por modelo según lo que el adaptador realmente implementa, no por las capacidades teóricas de la familia del modelo. Que la integración admita texto no significa que el modelo pueda responder: el estado «Disponible» de Ollama solo indica que Ollama enumera ese modelo sin metadatos de ejecución remota; no verifica que pueda generar una respuesta, y la verificación de un modelo remoto requiere una respuesta completada. Ollama y OpenAI implementan generación de texto. El adaptador adicional de [Chat Completions](configuration.md#proveedores-compatibles-con-chat-completions) admite streaming, salida estructurada y propuestas de herramientas en los modelos verificados por el operador. La consulta interactiva solicita texto.
- El adaptador OpenAI utiliza Responses API, destino HTTPS fijo, `store:false`, límites de respuesta y errores saneados. Su estado es pasivo y solo valida la conexión cuando se envía una consulta. La [facturación de la API de OpenAI](https://help.openai.com/es-es/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform) es independiente de la suscripción de ChatGPT. La vista previa muestra este aviso antes de la confirmación; Personal Budget no estima el precio de la consulta.
- Si se alcanza el límite local de consultas a OpenAI, el Asistente muestra cuánto esperar cuando dispone de un tiempo válido. Conserva la pregunta y la selección. No reenvía nada por su cuenta: vuelve a confirmar y pulsa «Enviar consulta a OpenAI» para reintentar. Si sales del Asistente mientras espera una respuesta, la aplicación interrumpe la espera. Esto no retira lo ya enviado ni garantiza que no se facture la consulta.
- Las claves API se configuran únicamente en `.env` y nunca se devuelven a la web ni se registran.
- No hay fallback entre proveedores.

## Asistente financiero

La comparación guiada de gasto funciona sin un modelo y solo lee resúmenes locales de Actual Budget. Para un mes en curso compara el tramo común del mes elegido con el anterior; para dos meses cerrados, usa ambos meses naturales. Las diferencias son de gasto neto registrado, no certifican que el historial esté completo ni identifican la causa del cambio. También puedes abrir la revisión del mes elegido; no se genera hasta que la inicias en Revisión financiera.

En **Asistente → Comparar gasto**, si solo un mes tiene movimientos de ingresos o gastos registrados, se muestra el gasto neto de ese mes cuando las cuentas y la divisa coinciden y no faltan conversiones. El otro mes no se muestra como cero y no se calcula una diferencia. Si faltan conversiones, el Asistente enlaza a **Ajustes → Divisas** para revisar la moneda de la cuenta y los tipos de cambio. El enlace no modifica ajustes. Al volver con el enlace de Divisas, se conserva el mes elegido; la comparación anterior no se recupera. Pulsa **Comparar gasto** para consultar de nuevo con las cuentas vigentes.

- Selecciona Ollama para análisis financiero: el chat valida pregunta, periodo y ámbito antes de consultar Actual. En el mes en curso usa los mismos días del mes anterior y acorta el corte si aquel mes tiene menos días. Para los meses cerrados usa ambos meses completos. Si cambias las cuentas del análisis, se cancela la consulta local pendiente o se retira la respuesta del ámbito anterior. El borrador y las fechas se conservan; puedes volver a consultar sin envíos automáticos. Si Ollama no puede responder, comprueba que esté en ejecución y que el modelo elegido esté instalado. Tu pregunta se conserva para que puedas probar de nuevo cuando quieras.
- El backend calcula los agregados con finance-core y envía a Ollama un contexto compacto; no incluye descripciones, notas ni filas de movimientos. Si un periodo no tiene actividad registrada o contiene movimientos sin convertir, muestra el motivo y no compara importes entre periodos. Para el mes consultado, oculta las cifras si no hay movimientos consolidados y las marca como parciales si faltan conversiones.
- Las cifras se presentan desde el backend. La respuesta del modelo es cualitativa.
- El chat financiero no tiene tools, no navega, no puede leer ficheros/APIs, no dispone de permisos de escritura ni modifica Actual.
- Prompts y respuestas no se registran. Timeout, modelo ausente o runtime caído no bloquean el resto de la aplicación.

## Clasificación híbrida

La clasificación opcional requiere AI_ENABLED=true, AI_CATEGORY_CLASSIFICATION_ENABLED=true y OLLAMA_MODEL con un modelo local instalado.

La capa determinista actúa primero. Solo los casos sin evidencia suficiente pasan a la capa local; se envían referencias efímeras, catálogo de categorías permitido y, si se habilita, etiquetas normalizadas de beneficiarios. No se envían IDs reales de movimiento, cuentas, importes, fechas, notas ni filas históricas. Una salida inválida o incierta produce abstención y revisión manual.

AI_CATEGORY_CLASSIFICATION_INCLUDE_PAYEE=false evita enviar etiquetas normalizadas al modelo y desactiva esa clasificación por IA.

## Planificador conversacional

El planificador extrae intención a partir del texto escrito por la persona y un catálogo reducido de objetivos activos compatibles. No envía movimientos, cuentas, importes históricos ni saldos. El modelo no calcula proyecciones ni escribe objetivos/compromisos. El endpoint de previsualización siempre devuelve saved:false; los cambios persistentes se realizan en el flujo separado de Objetivos.

## Búsqueda web controlada (#84)

La investigación web es un segundo flujo independiente y no cambia el permiso del chat financiero. Requiere configurar WEB_SEARCH_ENABLED=true, un proveedor SearXNG y consentimiento explícito para cada consulta.

- El usuario escribe la consulta en el panel dedicado y confirma que autoriza su envío al proveedor externo.
- El backend envía a Ollama la consulta exacta y define una única tool allowlist llamada web_search.
- El modelo debe pedir exactamente esa búsqueda; la API rechaza una llamada ausente, adicional o con argumentos que modifiquen la consulta.
- El backend ejecuta SearXNG y devuelve un conjunto acotado de fuentes. La segunda inferencia usa los fragmentos como datos externos no confiables y no recibe tools.
- No se consulta el repositorio financiero ni se envía contexto financiero a Ollama en este flujo.
- La UI muestra proveedor, fecha de búsqueda, clase/dominio de fuente, enlaces originales y estado de recuperación documental. La segunda iteración recupera hasta tres documentos oficiales HTML/texto y, para normas BOE-A, metadatos/relaciones de la API de legislación consolidada; los extractos acotados se incorporan a la síntesis sin herramientas. DGT y TEAC se clasifican como tipos de criterio distintos de la norma publicada. Las limitaciones temporales BOE se muestran al usuario y no se presentan como validación jurídica. No se guarda historial de navegación ni se persisten documentos.
- El modo fiscal exige jurisdicción, materia, ejercicio fiscal, año de presentación y fecha de referencia explícitos. No se deducen desde movimientos ni ubicación del dispositivo.
- Los dominios oficiales admitidos incluyen AEAT, BOE, Hacienda, Seguridad Social, Xunta/DOG, CNMV y Banco de España. Un filtro de dominio restringe resultados, pero no certifica su vigencia o jerarquía jurídica.

La compatibilidad depende del soporte de tool calling estructurado del modelo/runtime. La validación live registrada para qwen3:8b se refiere al entorno probado; no garantiza otros modelos. Ante incompatibilidad se devuelve WEB_SEARCH_TOOL_UNSUPPORTED y no se ejecuta la búsqueda.

Consulta la guía de búsqueda web (web-search.md) para los límites, configuración del proveedor y lectura de resultados.

## Configuración, validación y límites

Las variables AI_ENABLED, OLLAMA_BASE_URL, OLLAMA_MODEL, OLLAMA_REQUEST_TIMEOUT_SECONDS y AI_MAX_CONTEXT_CHARS controlan la inferencia local. Las variables WEB_SEARCH_* configuran por separado el proveedor y sus límites.


La IA no constituye asesoramiento financiero, fiscal, jurídico ni profesional. Verifica los documentos originales y consulta a un profesional cuando dependa de circunstancias personales o de la vigencia normativa.
