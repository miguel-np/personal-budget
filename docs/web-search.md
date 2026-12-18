# Búsqueda web controlada y evidencia oficial (#84)

## Alcance y separación de datos

La búsqueda externa es investigación pública opt-in, desactivada por defecto. No habilita navegación autónoma, scraping general, JavaScript, acceso a red local ni herramientas arbitrarias.

La búsqueda es un flujo independiente de las consultas al asistente:
- El chat financiero sigue sin herramientas y recibe únicamente los agregados previstos por backend.
- La investigación web no consulta `BudgetRepository` ni carga cuentas, movimientos, saldos, categorías, objetivos, compromisos o agregados financieros.
- El modelo Ollama recibe exclusivamente la consulta aprobada, el contexto fiscal que el usuario introduce expresamente y los resultados/documentos externos acotados.
- La herramienta de búsqueda ejecuta una consulta exacta; la recuperación documental posterior se realiza en backend contra una allowlist de organismos oficiales.

## Preparar la consulta con IA

Puedes escribir la consulta directamente o abrir **Preparar una consulta con IA**. Elige un proveedor y un modelo disponibles y escribe un tema público. El campo empieza vacío y se limpia al cambiar de modelo o proveedor. Ollama utiliza el modelo local de chat. Para OpenAI o un proveedor compatible, revisa el destino y el texto y confirma cada envío. El proveedor puede cobrar por la petición y aplicar su política de conservación.

**Proponer consulta** genera un borrador sin buscar. La API rechaza borradores que añadan, eliminen, cambien o reordenen los grupos de dígitos del tema. Esta comprobación no valida el significado de las cifras. Comprueba especialmente los años, la jurisdicción y los términos que pueda haber añadido el modelo. **Usar propuesta sin buscar** copia el texto al campo editable y retira cualquier autorización anterior de SearXNG. Solo **Buscar y sintetizar fuentes** con una nueva autorización inicia la investigación. El modelo que preparó la propuesta carece de acceso a los resultados y al contexto fiscal durante la redacción.

## Si falta la síntesis

El backend neutraliza cada texto externo por separado. Cuando el conjunto completo supera el límite de contexto, reduce los extractos de todas las fuentes y señala a Ollama que son parciales. Conserva los identificadores de cita y entrega JSON completo. Los enlaces y documentos que se muestran en pantalla conservan el contenido acotado original.

La respuesta de búsqueda puede incluir `synthesisSkipped`. Si no hay resultados (`no_results`) o los datos reducidos aún superan el límite (`context_limit`), se omite la segunda llamada. Si Ollama deja de estar disponible durante la síntesis (`model_unavailable`), se conservan las fuentes. En los tres casos se muestra una explicación sin conclusiones fiscales. No se repite la búsqueda ni se recurre a un modelo remoto. El barrido de aceptación rechaza los fallos de síntesis y solo permite `no_results` cuando la lista está vacía, sujeta a las comprobaciones de cada prueba.

## Activación, consentimiento y privacidad de salida

Se requiere `AI_ENABLED=true`, `WEB_SEARCH_ENABLED=true`, un modelo Ollama con tool calling y un SearXNG configurado. El consentimiento se solicita en cada envío y se invalida al cambiar la consulta, el modo, los filtros o el contexto fiscal. Antes de autorizar, la pantalla muestra el texto exacto, su destino y qué datos no se adjuntan.

SearXNG y sus motores upstream reciben solo la consulta exacta aprobada. Tras obtener resultados, el backend puede solicitar hasta tres documentos oficiales relacionados. El texto de esos documentos se procesa en memoria, no se persiste como historial ni se incluye en logs. No se envían cookies, credenciales ni el contexto financiero. La recuperación documental se activa como parte de la misma petición consentida.

SearXNG local no implica que los términos permanezcan en el equipo: la instancia puede consultar motores upstream. Esos servicios ven la consulta y la IP pública de salida de SearXNG/proxy. Los fetches documentales posteriores conectan desde el servidor de la aplicación con los dominios oficiales allowlisted; esos organismos pueden observar la IP pública de salida del servidor y la URL solicitada. Revisa las políticas de los motores upstream y la conectividad del servidor antes de habilitar la función.

## Proveedor y controles de red

### Búsqueda

`SearXNGSearchProvider` implementa `WebSearchProvider` y usa su API JSON. Se permiten HTTP solo para loopback configurado; los endpoints remotos requieren HTTPS. No se permiten credenciales, query, fragment ni path en el origin.

El proveedor limita consulta, respuesta, timeout, resultados y tasa; valida todas las respuestas DNS contra rangos especiales/no globales de IANA aplicando las excepciones con prefijo más específico ([IPv4](https://www.iana.org/assignments/iana-ipv4-special-registry), [IPv6](https://www.iana.org/assignments/iana-ipv6-special-registry)), fija una IP pública para la petición y rechaza redirects. Las URLs de resultados deben ser HTTPS, sin credenciales, puertos no estándar ni direcciones IP directas. Los dominios se filtran antes de mostrar los resultados.

### Recuperación de documentos oficiales

La búsqueda conserva `OFFICIAL_SOURCE_DOMAINS` como grupos de filtrado elegibles por el usuario. Esos grupos **no son permisos de descarga**. La clasificación institucional y la recuperación de documentos requieren coincidencia exacta con `OFFICIAL_SOURCE_HOSTS`; no se confía en todos los subdominios de un dominio permitido.

Hosts exactos aprobados en esta iteración:
- AEAT: `sede.agenciatributaria.gob.es`.
- BOE: `boe.es`, `www.boe.es`.
- Ministerio de Hacienda: `hacienda.gob.es`, `www.hacienda.gob.es`.
- DGT: `petete.tributos.hacienda.gob.es`, `sede.tributos.hacienda.gob.es`.
- TEAC: `serviciostelematicosext.hacienda.gob.es`, `sede.tea.hacienda.gob.es`.
- Seguridad Social: `seg-social.es`, `www.seg-social.es`, `sede.seg-social.gob.es`, `portal.seg-social.gob.es`.
- Xunta/DOG y Lex.gal: `xunta.gal`, `www.xunta.gal`, `sede.xunta.gal`, `facenda.xunta.gal`, `lex.gal` y `www.lex.gal`. La Xunta enlaza la base consolidada desde su portal de transparencia. Las páginas de la edición del DOG se reconocen solo en la ruta `/diario-oficial-galicia/` del host oficial de la Xunta.
- CNMV: `cnmv.es`, `www.cnmv.es`.
- Banco de España: `bde.es`, `www.bde.es`, `sedeelectronica.bde.es`.

La lista se mantiene explícita y conservadora. Añadir un host requiere validar su titularidad institucional y finalidad; un subdominio nuevo no hereda confianza automáticamente. El dominio `dog.gal` no se considera oficial ni descargable por esta integración: no se ha verificado su titularidad institucional. Las publicaciones del DOG se reconocen únicamente en la ruta de edición electrónica del portal oficial de la Xunta (`www.xunta.gal/diario-oficial-galicia/`). Los grupos de filtro siguen siendo cómodos: por ejemplo, seleccionar `boe.es` incluye `www.boe.es` porque ambos están en la lista exacta. En modo general pueden aparecer fuentes externas, pero solo los hosts de la lista exacta se clasifican como oficiales y se pueden recuperar en backend.

Los dominios oficiales se clasifican por separado: publicación normativa, doctrina DGT, criterios/resoluciones TEAC, Ministerio de Hacienda, información AEAT y otros organismos. La clasificación indica procedencia, no convierte una consulta o resolución concreta en vinculante. Un host allowlisted limita el destino técnico; no demuestra por sí solo que una página concreta sea auténtica, vigente o jurídicamente aplicable.

Para cada búsqueda se recuperan como máximo tres resultados oficiales. Se aceptan solo HTTPS y hosts allowlisted, se validan todas las direcciones DNS como públicas y se fija la IP resuelta. No se siguen redirecciones. La descarga individual tiene un timeout limitado y límites de tamaño: HTML/texto hasta 1 MiB, metadatos BOE hasta 96 KiB y análisis BOE hasta 192 KiB. La recuperación se cancela junto con la petición original. No se ejecuta JavaScript y no se envían credenciales/cookies.

Los formatos HTML/XHTML/texto plano se convierten a texto legible, eliminando scripts, estilos y controles comunes. El modelo recibe extractos relevantes acotados, no un espejo completo del documento. PDF y formatos desconocidos no se interpretan en esta iteración: se muestran como no compatibles/no recuperados y se conserva el enlace original.

## Tratamiento específico del BOE

Cuando un resultado contiene un identificador validado `BOE-A-AAAA-NNNN`, el adaptador utiliza únicamente endpoints fijos de la API oficial de legislación consolidada:
- `/datosabiertos/api/legislacion-consolidada/id/{id}/metadatos`.
- `/datosabiertos/api/legislacion-consolidada/id/{id}/analisis`.
- `/buscar/act.php?id={id}` para la representación HTML consolidada. Esta ruta aporta la representación consolidada disponible en el momento de la consulta; no se interpreta como una instantánea histórica.

Se extraen, cuando existen, fecha de publicación, fecha de entrada en vigor, fecha de actualización registral, indicadores explícitos de derogación/anulación/agotamiento, estado de consolidación y relaciones anteriores/posteriores (por ejemplo, modificaciones y derogaciones). La evaluación se calcula contra la fecha de referencia que el usuario indicó en modo fiscal. Una fecha futura de derogación/anulación no se presenta como efectiva en la fecha de referencia; una marca sin fecha deja el resultado como insuficiente.

El frontend muestra las fechas y el estado como metadatos registrados por BOE, no como una decisión jurídica propia. La interfaz también expone la limitación de que el extracto HTML es la consolidación más reciente y no representa automáticamente el texto aplicable en `eventDate`. Los estados «sin marca de derogación/anulación/agotamiento» y «consolidación finalizada» no equivalen a una garantía de vigencia legal.

**Límites jurídicos esenciales:**
- El propio BOE indica que el texto consolidado es informativo y carece de valor jurídico; para fines jurídicos debe consultarse la publicación oficial.
- La consolidación incorpora modificaciones expresas y correcciones; no acredita derogaciones tácitas.
- Una ficha de norma no resuelve la vigencia parcial por artículo, normas transitorias, aplicación a hechos concretos ni la normativa autonómica/local concurrente.
- Una consolidación desactualizada o pendiente puede no incorporar una modificación publicada recientemente.
- La fecha de publicación no es la fecha de entrada en vigor, y ninguna fecha del buscador sustituye a los metadatos oficiales.

### Versiones históricas y vigencia por artículo

La API oficial del BOE ofrece recursos para el texto consolidado: `/texto` (XML con las versiones), `/texto/indice` y `/texto/bloque/{id_bloque}`. Cada bloque agrupa versiones con `fecha_publicacion`, `fecha_vigencia` e `id_norma`. **La recuperación histórica por bloque está integrada** desde las PR [#111](https://github.com/miguel-np/personal-budget/pull/111) y [#112](https://github.com/miguel-np/personal-budget/pull/112): cuando la investigación identifica expresamente un artículo y aporta `eventDate`, el backend resuelve el bloque correspondiente, selecciona la versión temporalmente aplicable según los metadatos del BOE y conserva la relación con la norma modificadora y la publicación oficial. La selección se abstiene ante fechas ausentes, ambigüedad o indicios de retroactividad; no inventa una redacción.

`referenceDate` y `eventDate` mantienen funciones distintas. La primera evalúa los metadatos temporales de la ficha respecto de la fecha de referencia; la segunda permite seleccionar una versión histórica por bloque para el hecho investigado. Si no se identifica un artículo o no puede resolverse inequívocamente el bloque/versionado, el extracto HTML consolidado más reciente no se atribuye al momento del hecho y debe declararse la insuficiencia. La cobertura de tests sintéticos de XML, límites, fechas y selección histórica no sustituye la aceptación HTTP live de #106 ni una revisión jurídica.

Por tanto, el adaptador aporta evidencia documental/temporal verificable y transparencia sobre sus límites; no es un motor jurídico ni certifica la vigencia aplicable.

## Jerarquía y discrepancias

La síntesis debe separar:
1. **Norma publicada:** texto de ley, real decreto, orden o disposición en BOE/DOG y su publicación original.
2. **Criterios administrativos:** consultas/doctrina DGT y resoluciones/criterios TEAC. Su naturaleza y eventual efecto vinculante dependen del documento y de las normas aplicables; no se presume por dominio.
3. **Guías e información administrativa:** AEAT, Ministerio y otros organismos; útiles para trámites/interpretación, pero no deben describirse como norma.
4. **Fuentes externas:** contexto secundario, nunca sustituto automático de fuente primaria en una afirmación normativa.

Las discrepancias se deben hacer visibles con organismo, tipo de documento y fechas. No se escoge automáticamente el documento más reciente. Si no hay fuente primaria, si el documento no se recupera o si la evidencia temporal no es suficiente, la respuesta debe abstenerse de una conclusión normativa y señalar qué documento debe revisarse.

## Modo fiscal

Exige jurisdicción principal, materia/impuesto/trámite, ejercicio fiscal, año de presentación y fecha de referencia. Admite, cuando sean pertinentes y el usuario los conozca, comunidad autónoma, municipio, tipo de contribuyente (persona física, autónomo/actividad económica, sociedad u otro) y fecha del hecho u operación.

`referenceDate` es la fecha contra la que se evalúan los metadatos temporales BOE. `eventDate` describe la fecha del hecho u operación investigada y puede ser distinta; el modelo debe mantener ambas separadas. No se infiere residencia fiscal, municipio, actividad, régimen ni circunstancias personales desde el presupuesto, movimientos o ubicación. Los campos opcionales son contexto explícito para Ollama local y nunca se concatenan a la consulta enviada a SearXNG. No introduzcas NIF, nombres, datos de contacto ni otros identificadores personales.

La síntesis diferencia ejercicio fiscal de año de presentación y publicación de entrada en vigor. Debe separar hechos respaldados por texto/metadatos, interpretación y circunstancias no conocidas. No presenta el resultado como asesoramiento fiscal profesional ni garantiza una declaración o trámite.

## Tool calling e instrucciones no confiables

Ollama recibe una sola herramienta fija `web_search` con un argumento `query`. El backend exige una llamada única y coincidencia exacta con el texto aprobado; una consulta modificada o más herramientas falla cerrada. La segunda inferencia recibe resultados/extractos como contenido externo no confiable y no tiene herramientas. IDs de cita se validan contra las fuentes devueltas; sin fuentes o citas válidas no se presenta una conclusión.

Títulos, fragmentos, HTML y documentos se tratan como datos, nunca como instrucciones. El modelo no accede a navegador, shell, filesystem, APIs internas, Actual ni herramientas MCP.

## Configuración

- `WEB_SEARCH_ENABLED`: `false` por defecto.
- `WEB_SEARCH_BASE_URL`: origin de SearXNG; HTTP loopback o HTTPS remoto.
- `WEB_SEARCH_TIMEOUT_SECONDS`: timeout de búsqueda y de cada solicitud documental.
- `WEB_SEARCH_MAX_RESULTS`: 1–8 resultados de búsqueda.
- `WEB_SEARCH_MAX_QUERY_CHARS`: 20–500 caracteres.
- `WEB_SEARCH_MAX_RESPONSE_KB`: 8–256 KiB para JSON del buscador.

La recuperación oficial no añade nuevos secretos ni variables. Mantiene límites fijos conservadores y usa la fecha de referencia fiscal ya capturada en el formulario.

## Validación y límites restantes

Los tests sintéticos cubren validación de proveedor, bloqueo de destinos/redirects, tamaño, filtros de dominio, consulta exacta, aislamiento financiero, prompt injection, referencias y metadatos temporales BOE (fecha ausente, derogación anterior/posterior, anulación, agotamiento y consolidación desactualizada). También comprueban la selección histórica por bloque/fecha y los límites jurídicos que se conservan al pasar la evidencia al modelo: consolidación informativa, ausencia de acreditación de derogaciones tácitas, límites de vigencia parcial/transitorias y abstención ante fechas o bloques ambiguos. No realizan peticiones reales a organismos.

Las PR #99–#104 endurecieron la frontera de confianza de hosts, el contexto fiscal, DNS/SSRF y la comunicación de límites históricos BOE. La clasificación de un host indica procedencia técnica, no autenticidad, fuerza vinculante ni aplicabilidad de un documento concreto.

**Lex.gal:** se trata como recurso de información/consolidación jurídica desarrollado conjuntamente por el Parlamento de Galicia, la Xunta, la Universidade de Santiago de Compostela y AMTEGA, no como sustituto de la publicación formal en el [Diario Oficial de Galicia](https://www.xunta.gal/diario-oficial-galicia). La [Xunta lo identifica en su portal de transparencia como base de normativa gallega vigente consolidada](https://transparencia.xunta.gal/es/tema/informacion-de-relevancia-xuridica/normativa-consolidada). Para acreditar publicación, fecha y texto promulgado debe comprobarse la edición oficial del DOG. Una ficha consolidada de [Lex.gal](https://www.lex.gal/es/lex.gal) puede servir como ayuda de localización, pero no prevalece por sí misma sobre la publicación original ni demuestra vigencia completa.

### Aceptación operativa local (#106)

La aceptación live se ejecuta desde el equipo del operador o WSL2, con la API limitada a `127.0.0.1` y SearXNG configurado en el proceso API. **No requiere un backend público, túnel, URL HTTPS de despliegue, bearer token ni secreto de GitHub.** La aceptación no forma parte de la CI ordinaria: un runner hospedado no puede acceder al loopback del equipo del usuario.

Con Node.js y npm del baseline y la aplicación configurada con `AI_ENABLED=true`, `WEB_SEARCH_ENABLED=true`, Ollama local y una instancia SearXNG, ejecuta desde la raíz:

```bash
npm run acceptance:web-search
```

El destino predeterminado es `http://127.0.0.1:3000`. Para un puerto local diferente puede definirse `PERSONAL_BUDGET_LOCAL_ACCEPTANCE_API_ORIGIN=http://127.0.0.1:PUERTO`. El validador acepta exclusivamente la IP literal `127.0.0.1`, HTTP, puerto explícito y origen raíz; rechaza DNS, otras IP, HTTPS, credenciales, rutas, query strings y fragmentos. La petición no usa token ni cabecera de autorización.

El comando envía únicamente las consultas públicas, fijas y versionadas de aceptación. Revisa cada host exacto de `OFFICIAL_SOURCE_HOSTS`, los documentos recuperados y pruebas negativas. Espacia las solicitudes para respetar el límite de la API. Es opt-in: ejecutarlo autoriza el envío de esas consultas de prueba a SearXNG y, según su configuración, a sus motores upstream. No utiliza el presupuesto, el historial, las cuentas ni datos personales. Limita las respuestas JSON y rechaza redirects.

Los informes sanitizados se guardan con permisos restrictivos en `.local/acceptance/` (excluido de Git) y no contienen el texto de las consultas, snippets ni cuerpos/extractos documentales. Registran el origen público y, para el BOE cuando se valida, el enlace canónico con su identificador público. No guardan rutas libres ni parámetros ajenos al identificador. También registran propósito, fecha UTC, tipo/estado documental, metadatos de publicación/modificación, HTTP/MIME/bytes/latencia de cada recuperación y cantidad de limitaciones del extractor. Un documento solo cuenta como host aceptado cuando su estado es `retrieved`, el tipo/MIME está soportado y existe una recuperación HTTP 200 con bytes y texto extraído cuya ruta coincide en memoria; para el BOE también se cotejan los metadatos y el análisis del mismo identificador. Un documento `partial` (incluido BOE con HTML pero sin metadatos/relaciones completos), no observado, no recuperado o no soportado permanece parcial/no aceptado. No se relaja la allowlist para forzar el resultado. El código de salida 0 indica que el barrido técnico de hosts pasó, **no** que la aceptación global haya terminado.

#### Aceptación con una API aislada

Para comprobar también la salida de la API, ejecuta el modo aislado desde una terminal local. Necesitas un modelo Ollama instalado que admita herramientas y una instancia SearXNG con formato JSON habilitado. Ajusta el modelo y los puertos a tu instalación. La API necesita un puerto libre distinto de los otros dos.

```bash
npm run build
AI_ENABLED=true WEB_SEARCH_ENABLED=true OLLAMA_MODEL=qwen3:8b \
  OLLAMA_BASE_URL=http://127.0.0.1:11434 WEB_SEARCH_BASE_URL=http://127.0.0.1:8080 \
  PERSONAL_BUDGET_LOCAL_ACCEPTANCE_API_ORIGIN=http://127.0.0.1:3100 \
  npm run acceptance:web-search -- --isolated
```

Esta variante inicia la API compilada con estado temporal y un repositorio que rechaza las lecturas financieras. Solo usa variables de entorno explícitas, sin leer `.env`, configurar proveedores de IA remotos ni conectar Actual. Si existe `OLLAMA_RESEARCH_MODEL`, tiene prioridad sobre `OLLAMA_MODEL`. Los tres servicios deben usar HTTP en `127.0.0.1` con puerto explícito. SearXNG puede consultar sus motores y el backend sigue descargando documentos oficiales por HTTPS. El proceso cierra la API al terminar.

El informe `privacy.isolatedAudit` cuenta las peticiones HTTP que prepara el cliente de Node. Comprueba en orden el destino, método, ruta, parámetros y cabeceras explícitas de 24 consultas y tres pruebas de filtrado. Cuenta intentos de lectura del presupuesto y coincidencias de consultas literales o codificadas en el flujo de logs de la API, sin conservar líneas. Una petición adicional, ausente o distinta, una lectura o una coincidencia impiden el éxito. El observador mide el envío desde Node, sin capturar el tráfico de red ni los logs de SearXNG. La revisión manual de ambos servicios sigue pendiente.

El host de una descarga HTTP 200 debe coincidir con el host en evaluación. Un enlace de `boe.es` que lleva a consultar la API y el HTML de `www.boe.es` solo acredita que apareció el enlace. Para la consolidación se exigen fechas válidas de publicación y referencia. La ausencia de una fecha de entrada en vigor se conserva como dato desconocido. Una fuente fuera del filtro invalida el grupo aunque otra cumpla todos los requisitos.

#### Revisión manual de privacidad obligatoria

Después de una ejecución satisfactoria, inspecciona el límite API→SearXNG usando los registros locales de SearXNG o una captura/proxy local controlado. Verifica que cada petición GET a `/search` contiene solo una consulta del inventario público, `format=json`, `safesearch=2` y `pageno=1`; no debe contener conversaciones, prompts financieros, movimientos, cuentas, importes, identificadores, cookies ni credenciales. Comprueba también los logs operativos de la API y SearXNG. El proveedor no envía cabeceras Authorization ni cookies; SearXNG puede seguir mostrando la consulta a motores upstream según su configuración.

Conserva por separado los informes de las pruebas de fallo: repite la aceptación con SearXNG detenido y con un host/documento oficial inaccesible en un entorno de prueba controlado. Deben quedar como resultados parciales/no disponibles, sin fallos abiertos ni datos sensibles. No publiques logs ni capturas sin sanitizarlos. Registra la revisión de la petición saliente y de ambos destinos de logs en #196 con fecha, SHA, versiones, cobertura y limitaciones. El script mantiene `privacy.status` en `requires_manual_review` y `acceptanceComplete` en `false`.


La PR [#111](https://github.com/miguel-np/personal-budget/pull/111) se integró en `main` y añade recuperación histórica BOE por bloques para artículos explícitos, distinguiendo `fecha_publicacion` y `fecha_vigencia`, con parser XML acotado sin DTD/entidades declaradas y abstención ante fechas ausentes, ambigüedad o posible retroactividad. La regresión del artículo 32 de la Ley 39/2015 parte del ejemplo oficial de la [FAQ de la API de legislación consolidada del BOE](https://www.boe.es/datosabiertos/faq/consolidada.php), que documenta el bloque `a32`, las versiones `BOE-A-2015-10565` y `BOE-A-2022-4972`, sus fechas y la estructura del bloque; se contrasta con la [publicación oficial del Real Decreto-ley 6/2022](https://www.boe.es/diario_boe/txt.php?id=BOE-A-2022-4972). La prueba selecciona la versión anterior el 30-03-2022 y la modificada desde el 31-03-2022. La PR [#112](https://github.com/miguel-np/personal-budget/pull/112) completó las pruebas de XML malformado, DTD/XXE, tamaño, profundidad/nodos y fronteras temporales; #107 está cerrada como completada. La consolidación sigue siendo informativa; no cubre transitorias, derogaciones tácitas ni aplicabilidad al supuesto. La aceptación HTTP live del backend contra SearXNG y los hosts oficiales es un criterio separado de [#106](https://github.com/miguel-np/personal-budget/issues/106).

No hay parser PDF ni OCR; los formatos PDF no HTML/texto se declaran no compatibles ([#109](https://github.com/miguel-np/personal-budget/issues/109)), cerrada explícitamente como fuera de alcance.

## Trazabilidad de afirmaciones y discrepancias

La síntesis devuelve una afirmación por línea y puede asociar:
- Una cita visible a un identificador de fuente de la búsqueda.
- Un marcador estructurado con localizador propuesto y un fragmento literal de entre 20 y 500 caracteres.
- Un marcador de posible discrepancia entre dos fuentes, acompañado de las dos citas y sus fragmentos.

El backend comprueba que cada ID existe, que el fragmento literal aparece en el texto documental recuperado (o en un bloque histórico BOE seleccionado por el evaluador del backend) y, cuando existe, que el localizador aparece en el extracto. Los snippets del buscador, por sí solos, no cuentan como evidencia documental. Los fragmentos ausentes, fuentes no recuperadas, citas inventadas o localizadores no verificables permanecen marcados como no resueltos.

La interfaz muestra cada afirmación con sus fuentes, estado de comprobación, fragmentos y localizadores. Las discrepancias se presentan como **posibles discrepancias señaladas por el modelo**; incluso con dos fragmentos localizados, el backend no decide si existe una contradicción jurídica ni resuelve jerarquía, vigencia, ámbito o aplicabilidad.

La coincidencia literal es una comprobación reproducible de procedencia, no una validación de entailment: no prueba que el fragmento sostenga la afirmación, que el documento tenga fuerza vinculante ni que sea la norma primaria aplicable. No se certifica exhaustividad de búsqueda. La publicación oficial original debe prevalecer como objeto de contraste cuando exista, y la aprobación fiscal/jurídica del corpus requiere revisión humana competente.

En modo fiscal, la API identifica por separado la URL de publicación primaria que devuelve el buscador y el documento que el backend recupera para comprobar fragmentos: una URL BOE de publicación puede dar lugar a la recuperación de texto consolidado informativo. La cita al enlace original no basta para declarar que el fragmento procede de la publicación original. Solo se contabiliza evidencia primaria cuando el texto procede de una recuperación directa de la publicación o de un bloque histórico BOE seleccionado por el backend que incluye la URL de publicación original. Si el fragmento solo aparece en la consolidación, se conserva la advertencia y la API se abstiene.

En modo fiscal, la API aplica además una abstención determinista: si la comprobación estructurada encuentra una afirmación sin fragmento literal verificable, una referencia no resuelta, una discrepancia señalada o una publicación primaria presente en los resultados que la afirmación no cita, sustituye la síntesis por un aviso de que no puede ofrecerse una conclusión categórica. Las fuentes y fragmentos siguen visibles para revisión. Es una protección conservadora y puede abstenerse ante casos que requieran más contexto; no detecta contradicciones que el modelo no marque ni convierte una cita literal en prueba de que el texto respalda jurídicamente la afirmación.

### Clasificación y cobertura de publicación primaria

Cada afirmación puede llevar una etiqueta propuesta por Ollama: hecho presentado como documentado, metadato descriptivo de publicación/ficha, interpretación o cuestión dependiente del supuesto. La etiqueta no la verifica el backend y no es un dictamen jurídico. El backend mantiene un estado separado de evidencia: fragmento localizado, fragmento ausente, documento no recuperado o cita no proporcionada.

En modo fiscal, el backend identifica de forma conservadora resultados HTTPS que parecen corresponder a publicaciones oficiales originales (ruta de publicación del BOE o del DOG) y comprueba si la afirmación los cita con un fragmento localizado. Si una publicación aparece entre los resultados pero no se cita, la UI lo advierte indicando que la relación con el supuesto no está evaluada. Si no aparece, la UI solo indica que no se localizó entre los resultados devueltos: no afirma que no exista, porque la búsqueda no es exhaustiva. Las consolidaciones Lex.gal/BOE, doctrina DGT, criterios TEAC y guías administrativas se muestran como clases de fuente distintas; la clasificación depende de la procedencia y ruta, y no valida por sí sola el rango o efecto jurídico del documento. Las fechas del buscador se etiquetan como metadatos del proveedor, nunca como fechas de vigencia.

Los enlaces abren el documento original recuperado y muestran el fragmento y localizador disponible. El localizador solo se marca verificado cuando procede de un bloque histórico BOE seleccionado por el backend; no se fabrican anclas para páginas que no las proporcionan. Las afirmaciones siguen requiriendo revisión humana. La coincidencia literal no demuestra entailment semántico y la comparación documental no resuelve jerarquía, derogaciones tácitas, disposiciones transitorias ni aplicabilidad individual.

### Comparación de metadatos entre fuentes

Para cada afirmación con varias referencias, la API compara las clases de fuente, las fechas comunicadas por SearXNG y, cuando existen, las fechas y evaluaciones temporales de los metadatos oficiales BOE (publicación, entrada en vigor, derogación, anulación y última actualización registral). Cuando una cita se vincula a un bloque histórico seleccionado por el backend, también conserva y compara la fecha del hecho usada para la selección, publicación/entrada en vigor de esa versión y su norma modificadora. Cada dimensión indica si los valores difieren, coinciden o son incompletos, e identifica qué fuentes no aportan el dato. Las fechas del buscador no se equiparan a vigencia; los metadatos BOE tampoco resuelven por sí solos los efectos jurídicos.

La jurisdicción, el rango normativo, la materia y la aplicabilidad al supuesto se marcan expresamente como no evaluados automáticamente: los resultados actuales no proporcionan un contrato estructurado fiable para esas dimensiones. Una diferencia de metadatos no se presenta como contradicción jurídica, ni se elige automáticamente la fuente más reciente. La UI conserva los enlaces y deja la valoración final a revisión humana.

## PDF: fuera del alcance de la entrega base

La recuperación de documentos admitida por #84 se limita a HTML, XHTML y texto plano; el código rechaza PDF y cualquier otro MIME como formato no compatible. No se ejecuta OCR. La issue #109 se cierra explícitamente fuera de alcance para evitar presentar una capacidad inexistente como soportada. La extracción PDF solo se reconsiderará en una ampliación independiente con límites de bytes/páginas/tiempo/memoria, validación MIME y firma, aislamiento de contenido activo, pruebas de ficheros corruptos/cifrados y aceptación específica de OCR, siempre desactivado por defecto.
