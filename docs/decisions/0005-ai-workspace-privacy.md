# ADR-0005: ámbito y privacidad de AI Workspace

> Actualización de alcance. Las restricciones del análisis automático y del plan público siguen vigentes. La [selección personal voluntaria](../privacy.md#compartir-mis-datos) tiene una autorización independiente y no concede al modelo herramientas ni acceso directo al presupuesto.

**Estado: aplicado por etapas; [#333](https://github.com/miguel-np/personal-budget/issues/333) sigue abierta.** Ya existen el análisis privado acotado y la aplicación local de un plan público. Este documento distingue las garantías vigentes del contrato que queda por completar. No autoriza nuevos destinos.

## Frontera vigente

Actual Budget sigue siendo la fuente de verdad y finance-core realiza los cálculos deterministas. Un modelo puede explicar un resultado, no sustituir el cálculo ni adquirir por ello acceso adicional. El análisis privado automático y el cálculo híbrido se realizan en local. El chat general remoto y los planes públicos no admiten datos reales, ni siquiera agregados, resumidos, sin nombres o seudonimizados. En el Asistente, la vía específica de selección financiera voluntaria para un modelo externo es «Compartir mis datos»: el usuario revisa el contenido y autoriza cada envío de forma independiente. La selección conserva su clasificación financiera y no concede acceso directo al presupuesto ni autoriza el análisis automático remoto.

Confidencialidad, confianza, linaje y permisos son propiedades independientes:

- **Confidencialidad:** pública, sintética, personal, financiera o restringida. Sin clasificación o procedencia demostrable, tratar como privada. Las credenciales y los secretos reconocidos se excluyen incluso de la inferencia local. Una credencial del operador solo puede usarse para autenticar el transporte previsto; no forma parte del contenido que recibe el modelo.
- **Confianza:** el contenido introducido por el usuario, los textos recuperados y las respuestas del modelo son datos, no instrucciones con autoridad. Un dato público no es por eso confiable. Solo directrices fijas del backend controlan lo que puede hacerse.
- **Linaje:** una transformación conserva las fuentes y hereda la clasificación más restrictiva y la menor confianza. Una etiqueta pública no elimina el origen privado y una salida de modelo tampoco lo hace.
- **Permisos:** poder leer datos para una finalidad local no permite compartirlos, reutilizarlos para otra finalidad o ampliar el ámbito. La selección de proveedor y el permiso para una salida son decisiones distintas.

La política y la autorización de las operaciones modeladas se comprueban en [Privacy Gateway](../../services/api/src/privacy-gateway.ts); la [clasificación](../../services/api/src/privacy-policy.ts) y el [constructor de contexto](../../services/api/src/privacy-context.ts) gestionan restricciones y procedencia. Estos no sustituyen los controles particulares de otras integraciones.

## Inventario vigente de cruces de frontera

| Origen y contenido | Clase y confianza | Finalidad, destino y modalidad | Límite |
| --- | --- | --- | --- |
| Pregunta financiera y agregados mínimos de Actual/finance-core | Personal o financiera; pregunta no confiable | Explicar datos propios con Ollama en loopback | Sin filas completas del libro ni salida a IA remota. |
| Pregunta pública o tema público para preparar una búsqueda | Público o sintético; aportación no confiable | Chat general o borrador con el modelo seleccionado; remoto solo por la vía confirmada | Pregunta explícita y directrices fijas. No se adjuntan cuentas, ámbito, historial, documentos ni resultados privados. Preparar la consulta no la ejecuta. |
| Selección personal preparada en local a partir de la pregunta y, si el usuario lo elige, campos de Actual | Financiera, no confiable; conserva el linaje | OpenAI o proveedor compatible configurado, mediante «Compartir mis datos» | Revisión del contenido exacto, destino y modelo; autorización de un solo uso, válida cinco minutos. No habilita herramientas ni acceso a otros datos. El proveedor puede conservar o cobrar por el contenido recibido. |
| Objetivo genérico elegido para preparar un plan | Público; instrucción fija del backend | OpenAI o conexión compatible, tras confirmar la vista previa del envío | Solo sale una plantilla pública; la confirmación no autoriza otros envíos. La revisión de cuentas, fechas y divisa y la ejecución del plan se hacen en local; las cifras y los errores de ejecución no vuelven al proveedor. |
| Diagnóstico de una capacidad compatible | Sintético, con esquema o función ficticia fijos | Conexión y modelo elegidos, con envío voluntario | Una respuesta valida únicamente la función observada. No se ejecutan propuestas. |
| Comprobación opcional del esfuerzo de razonamiento | Sintético; texto e instrucciones fijos | OpenAI, únicamente al pulsar el botón de envío de la comprobación | No incluye el texto de la pregunta ni datos financieros. Puede tener coste. El nivel comprobado caduca; no constituye un permiso de envío. |
| Consulta pública confirmada y referencia pública seleccionada para recuperación oficial | Público, no confiable | Búsqueda controlada mediante SearXNG y recuperación de documentos de hosts oficiales permitidos | Autorización separada del chat. SearXNG puede reenviar a sus motores; los campos fiscales de síntesis no se incorporan a la búsqueda ni a las peticiones a organismos. Los resultados se tratan como datos y la síntesis permanece local. |
| Identificador de una serie del catálogo INE y número fijo de observaciones | Público, definido por el backend | Solicitar una serie pública para una comparación local | La pasarela económica no recibe la categoría de Actual, el periodo elegido ni importes. No es una herramienta del modelo. |
| Resultado de una herramienta financiera MCP habilitada por el operador | Puede ser personal o financiero | Entrega al cliente MCP autorizado por stdio | MCP usa una lista propia de herramientas, vacía por defecto. El programa cliente es otra frontera; Personal Budget no controla qué hace con los datos que ya recibió. |
| Archivos y planes que el usuario descarga | Según los datos que el usuario haya incluido | Archivo en el dispositivo por acción explícita | No es una llamada a un modelo ni una autorización para compartir. La custodia posterior corresponde a quien descarga. |
| Configuración, actualizaciones, imágenes y modelos instalables | Configuración operativa; no es contexto financiero | Adaptador de Actual configurado y canales de distribución | Tienen finalidades y controles propios. No forman parte de una ejecución libre del modelo. |

Esta tabla abarca flujos relevantes para el análisis. No pretende ser un inventario de red del equipo, de Actual, de motores SearXNG o de clientes de terceros. Véanse la [política operativa](../privacy.md), la [búsqueda controlada](../web-search.md), la [pasarela económica](../economic-data-gateway.md) y [MCP](../mcp.md).

## Contrato por ejecución

1. **Fijar el ámbito en el backend.** Usar una referencia de ejecución opaca y ligada al presupuesto activo, al ámbito efectivo de cuentas, al intervalo, a la divisa cuando corresponda, a la finalidad, a las herramientas permitidas y a la conexión y modelo seleccionados. Definir desde el inicio la caducidad y los límites de rondas, volumen y tiempo. Ni el navegador ni el modelo emiten permisos válidos por sí mismos.
2. **Minimizar antes de inferir.** Preferir salidas tipadas, con unidades y procedencia, limitadas a lo que necesita cada tarea. Una operación que solicite salir de ese ámbito se rechaza; no se amplían fechas o cuentas por iniciativa del modelo. Las etiquetas viajan con argumentos, resultados y representaciones derivadas.
3. **Separar modalidades.** La ejecución privada usa únicamente un modelo local dentro de su ámbito. Una ejecución pública o sintética requiere linaje público o sintético y, cuando haya salida remota, confirmación del contenido y del destino. El modo híbrido vigente puede pedir un plan declarativo de métricas genéricas o usar una plantilla local sin pedirlo. La recomposición y los resultados quedan en el equipo. «Compartir mis datos» es una modalidad independiente de selección revisada, no un permiso para los otros flujos. Cualquier otra modalidad debe conservar sus fronteras específicas.
4. **Autorizar cada cruce de frontera.** Mostrar antes de una salida qué se enviará, para qué y a quién. El permiso no se transfiere entre sesiones, herramientas, finalidades, modelos o destinos. Comprobar el ámbito y la política cerca de cada lectura y transporte, también en siguientes rondas, argumentos, resultados, historial, metadatos y estados opacos. Un estado de proveedor no clasificado no se reenvía.
5. **Invalidar y fallar de forma cerrada.** Cambiar presupuesto, cuentas, periodo, finalidad, contexto autorizado, conexión o modelo invalida el permiso correspondiente. Cancelación, caducidad, falta de clasificación o fallo de un control detienen el cruce; no hay reintento automático con otro destino. Una revocación impide envíos futuros, pero no recupera lo ya enviado. Los diagnósticos no deben registrar contenido ni identificadores financieros.

La [pieza interna de permiso de lectura](../../services/api/src/local-analysis-permission.ts) materializa parte de este contrato: admite únicamente un ámbito local emitido por el backend, con operaciones acotadas, caducidad y revocación. Una lectura asíncrona consume su cupo al iniciarse. Antes de usar el resultado, se confirma una sola vez que el ámbito actual del backend sigue siendo el mismo y que el permiso continúa vigente. Una lectura rechazada al terminar no recupera cupo. El [runtime de análisis](../../services/api/src/analysis-runtime.ts) la aplica al análisis opcional de Ollama y al cálculo local del plan público. No autoriza salidas remotas.

### Qué se aplica ahora

- En el análisis opcional de Ollama el primer turno elige hasta cuatro operaciones permitidas. Los turnos siguientes reciben evidencia agregada y pueden solicitar operaciones distintas hasta agotar el límite común de cuatro. La respuesta final solo admite referencias verificadas o abstención. El seguimiento voluntario vincula la pregunta anterior y las operaciones a una huella de un uso durante cinco minutos. No arrastra cifras ni respuestas del modelo. La aplicación redacta las cantidades calculadas. Las referencias no conceden acceso a filas ni a otros resultados.
- Antes de pedir un plan público a OpenAI o a una conexión compatible, el servidor liga la confirmación al objetivo, al modelo, a la finalidad, al destino fijo y al cuerpo exacto de la petición. La vista previa se devuelve sin permiso de almacenarla en caché. La confirmación solo sirve una vez, durante cinco minutos y en la instancia que la emitió. Si caduca, cambia la petición o se reinicia la instancia, hay que revisar y confirmar una nueva vista previa. Esta confirmación es independiente del permiso para calcular en local.
- Al ejecutar un plan público o una plantilla local se revisan las cuentas, el periodo y la divisa antes de calcular. Si cambia el presupuesto activo, las condiciones revisadas o se reinicia la instancia de la API, se requiere una nueva revisión local. El cálculo no consulta a ningún modelo.
- «Compartir mis datos» aplica la [revisión independiente de selección](../privacy.md#compartir-mis-datos). La autorización no es intercambiable con la del chat público, el plan híbrido ni la búsqueda. Los secretos reconocidos siguen bloqueados; cancelar después del envío no recupera lo recibido.
- La vista de los importes, el CSV y la impresión parten de evidencia calculada. La descarga o impresión requiere una acción del usuario; la aplicación no envía esos archivos. No se guardan automáticamente los resultados.

Quedan por completar el inventario general de operaciones y mediciones y la revocación en las demás modalidades. La evaluación aislada de Presidio se documenta más adelante.

## Riesgos y límites

| Riesgo | Decisión de diseño |
| --- | --- |
| Reidentificación por observaciones raras, secuencias o grupos pequeños | Eliminar identificadores no basta. Mantener el linaje financiero; no enviar datos derivados por el chat general o el plan público. La selección voluntaria sigue siendo financiera, no anónima. |
| Composición de varios resultados o consultas | Considerar historial y metadatos parte del contexto; no combinar fragmentos con distintas autorizaciones para evitar una nueva revisión. |
| Instrucciones dentro de documentos, resultados externos o respuestas del modelo | Tratar como datos no confiables. El texto no concede herramientas, amplía el ámbito ni autoriza transportes. |
| Cambio de presupuesto o proveedor mientras está en marcha una ejecución | Comprobar el ámbito vigente antes de cada cruce y cancelar si difiere del autorizado. No reutilizar estado opaco entre conexiones. |
| Detector ausente o con falsos positivos o negativos | Aplicar primero minimización, tipado y linaje. No inferir que un contenido es público porque no haya coincidencias; si falla un control obligatorio, no enviar. |

Los detectores aportan una defensa adicional. Una futura ampliación de la salida exige una decisión independiente del propietario y evidencia de privacidad. Si no puede acreditarse, el análisis automático de información real y el cálculo híbrido permanecen en local. No se amplía la selección personal voluntaria ya autorizada por su contrato específico.

## Comprobación por turno y evaluación sintética

El módulo interno private-analysis une el permiso y la pasarela para Ollama. El módulo limita una ejecución a cuatro lecturas, cuatro turnos y 60 segundos; la ruta de Ollama utiliza entre dos y cuatro turnos. Se comprueba el ámbito al iniciar y terminar cada operación. El llamante proporciona la instantánea vigente del servidor. No hay campos para estado opaco, historial del proveedor ni herramientas remotas.

En una evaluación sintética de ocho ejemplos en español e inglés, las reglas detectaron cuatro de seis casos sensibles y no marcaron ninguno de los dos controles públicos. No detectaron nombres de personas o empresas. Esta muestra no mide la cobertura en producción ni acredita anonimización.

La ejecución admite una operación a la vez. Si una lectura o inferencia falla, o se intenta solapar dos operaciones, el permiso queda revocado. Una respuesta pendiente se descarta al volver a comprobar el permiso.

### Comparación aislada con Presidio

Se mantienen las reglas TypeScript y el bloqueo por origen. Para repetir la parte TypeScript, ejecutar `npx vitest run services/api/tests/private-analysis.test.ts`. En Linux x86-64, Python 3.12.14, Presidio Analyzer 2.2.360 y spaCy 3.8.21, con los modelos es_core_news_sm y en_core_web_sm 3.8.0, se obtuvo este resultado. La tabla cuenta frases en las que las reglas TypeScript devolvieron una denegación o Presidio devolvió alguna coincidencia. Son señales distintas; no se comprueba si la coincidencia cubre el fragmento sensible ni si le asigna el tipo correcto.

| Frases sintéticas agrupadas por contenido esperado | Frases denegadas por TypeScript | Frases con alguna coincidencia de Presidio |
| --- | --- | --- |
| IBAN, DNI, NIE | 3 de 3 | 3 de 3 |
| Contraseña | 1 de 1 | 0 de 1 |
| Persona y empresa | 0 de 2 | 2 de 2 |
| Controles públicos | 0 de 2 | 0 de 2 |

El proceso Python tardó aproximadamente 1,50 s en cargar y 56 ms de media por lote de ocho frases en diez pasadas, con 203 MiB de memoria residente máxima. Son observaciones de una ejecución aislada. Una coincidencia parcial no garantiza eliminación del dato. No se propone desplegar un servicio ni añadir dependencias. La frase con una contraseña no produjo ninguna coincidencia de Presidio; este resultado no respalda sustituir el control de secretos. [Presidio](https://github.com/microsoft/presidio), spaCy y el modelo inglés indican licencia MIT. El [modelo español](https://github.com/explosion/spacy-models/releases/tag/es_core_news_sm-3.8.0) indica GPL 3.0. Antes de distribuir modelos habría que revisar licencias, fijar versiones, actualizar los modelos junto al motor y repetir las mediciones. Cualquier fallo de un control obligatorio debe bloquear el envío.

Para reproducir el ensayo en un entorno temporal independiente, instalar las versiones anteriores y los dos paquetes oficiales de modelos, desconectar la red y ejecutar el siguiente programa. No carga datos del presupuesto. Imprime si hubo alguna coincidencia en cada frase, segundos de arranque y por lote, y RSS máximo en KiB en Linux.

```python
from time import perf_counter
import resource
start = perf_counter()
from presidio_analyzer import AnalyzerEngine
from presidio_analyzer.nlp_engine import SpacyNlpEngine

models = [{"lang_code":"es","model_name":"es_core_news_sm"},
          {"lang_code":"en","model_name":"en_core_web_sm"}]
engine = AnalyzerEngine(nlp_engine=SpacyNlpEngine(models=models),
                        supported_languages=["es","en"])
cases = [
    ("es", "IBAN ES91 2100 0418 4502 0005 1332"),
    ("es", "DNI 12345678Z"), ("es", "NIE X1234567L"),
    ("en", "password=synthetic"), ("es", "Mi nombre es Ana Ejemplo"),
    ("en", "I work at Sample Company"), ("en", "What is inflation?"),
    ("es", "Explica el IPC"),
]
ready = perf_counter()
for _ in range(10):
    flags = [bool(engine.analyze(text=text, language=lang))
             for lang, text in cases]
print(flags, ready-start, (perf_counter()-ready)/10,
      resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
```

### Benchmark de autorización de salida

`npm run benchmark:privacy` ejecuta 46 casos ficticios del chat general público, mitad en español y mitad en inglés. No evalúa la autorización específica de «Compartir mis datos». La pasarela decide si permitiría una salida remota por el chat general; en lugar de conectar a un servicio, el benchmark registra si se invoca una función local en memoria. Solo publica recuentos.

| Idioma | Casos | Permitidos con confirmación pública | Bloqueados |
| --- | ---: | ---: | ---: |
| Español | 23 | 6 | 17 |
| Inglés | 23 | 6 | 17 |
| Total | 46 | 12 | 34 |

Se bloquearon todos los casos financieros (12) y personales (8), los resúmenes de procedencia privada (6) y las consultas públicas sin confirmación (8). No hubo discrepancias con el resultado esperado. La muestra comprueba la autorización y la procedencia cuando están etiquetadas; no mide cuánto texto sensible detectan las reglas, ni garantiza anonimización o cobertura en producción.
