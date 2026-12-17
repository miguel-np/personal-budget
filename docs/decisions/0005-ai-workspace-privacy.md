# ADR-0005: ámbito y privacidad de AI Workspace

**Estado: propuesta para [#333](https://github.com/miguel-np/personal-budget/issues/333).** Este documento describe la frontera vigente y propone un contrato para futuras ejecuciones. No modifica la política, los flujos existentes ni los destinos permitidos; tampoco acredita que el nuevo contrato esté implementado.

## Frontera vigente

Actual Budget sigue siendo la fuente de verdad y finance-core realiza los cálculos deterministas. Un modelo puede explicar un resultado, no sustituir el cálculo ni adquirir por ello acceso adicional. El uso local es la única modalidad para analizar información personal o financiera real. La salida a IA remota no admite datos reales, ni siquiera si están agregados, resumidos, sin nombres o seudonimizados. El consentimiento no cambia esa regla.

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
| Consulta pública confirmada y referencia pública seleccionada para recuperación oficial | Público, no confiable | Búsqueda controlada mediante SearXNG y recuperación de documentos de hosts oficiales permitidos | Autorización separada del chat. SearXNG puede reenviar a sus motores; los campos fiscales de síntesis no se incorporan a la búsqueda ni a las peticiones a organismos. Los resultados se tratan como datos y la síntesis permanece local. |
| Identificador de una serie del catálogo INE y número fijo de observaciones | Público, definido por el backend | Solicitar una serie pública para una comparación local | La pasarela económica no recibe la categoría de Actual, el periodo elegido ni importes. No es una herramienta del modelo. |
| Resultado de una herramienta financiera MCP habilitada por el operador | Puede ser personal o financiero | Entrega al cliente MCP autorizado por stdio | MCP usa una lista propia de herramientas, vacía por defecto. El programa cliente es otra frontera; Personal Budget no controla qué hace con los datos que ya recibió. |
| Archivos y planes que el usuario descarga | Según los datos que el usuario haya incluido | Archivo en el dispositivo por acción explícita | No es una llamada a un modelo ni una autorización para compartir. La custodia posterior corresponde a quien descarga. |
| Configuración, actualizaciones, imágenes y modelos instalables | Configuración operativa; no es contexto financiero | Adaptador de Actual configurado y canales de distribución | Tienen finalidades y controles propios. No forman parte de una ejecución libre del modelo. |

Esta tabla abarca flujos relevantes para el análisis. No pretende ser un inventario de red del equipo, de Actual, de motores SearXNG o de clientes de terceros. Véanse la [política operativa](../privacy.md), la [búsqueda controlada](../web-search.md), la [pasarela económica](../economic-data-gateway.md) y [MCP](../mcp.md).

## Contrato propuesto por ejecución

1. **Fijar el ámbito en el backend.** Usar una referencia de ejecución opaca y ligada al presupuesto activo, al ámbito efectivo de cuentas, al intervalo, a la divisa cuando corresponda, a la finalidad, a las herramientas permitidas y a la conexión y modelo seleccionados. Definir desde el inicio la caducidad y los límites de rondas, volumen y tiempo. Ni el navegador ni el modelo emiten permisos válidos por sí mismos.
2. **Minimizar antes de inferir.** Preferir salidas tipadas, con unidades y procedencia, limitadas a lo que necesita cada tarea. Una operación que solicite salir de ese ámbito se rechaza; no se amplían fechas o cuentas por iniciativa del modelo. Las etiquetas viajan con argumentos, resultados y representaciones derivadas.
3. **Separar modalidades.** La ejecución privada usa únicamente un modelo local dentro de su ámbito. Una ejecución pública o sintética requiere linaje público o sintético y, cuando haya salida remota, confirmación del contenido y del destino. Un modo híbrido futuro solo podría pedir un plan declarativo sobre métricas genéricas: la recomposición y los resultados reales quedarían en el equipo, sin retorno al proveedor. No se habilita con esta propuesta.
4. **Autorizar cada cruce de frontera.** Mostrar antes de una salida qué se enviará, para qué y a quién. El permiso no se transfiere entre sesiones, herramientas, finalidades, modelos o destinos. Comprobar el ámbito y la política cerca de cada lectura y transporte, también en siguientes rondas, argumentos, resultados, historial, metadatos y estados opacos. Un estado de proveedor no clasificado no se reenvía.
5. **Invalidar y fallar de forma cerrada.** Cambiar presupuesto, cuentas, periodo, finalidad, contexto autorizado, conexión o modelo invalida el permiso correspondiente. Cancelación, caducidad, falta de clasificación o fallo de un control detienen el cruce; no hay reintento automático con otro destino. Una revocación impide envíos futuros, pero no recupera lo ya enviado. Los diagnósticos no deben registrar contenido ni identificadores financieros.

La [pieza interna de permiso de lectura](../../services/api/src/local-analysis-permission.ts) materializa parte de este contrato: admite únicamente un ámbito local emitido por el backend, con operaciones acotadas, caducidad y revocación. Una lectura asíncrona consume su cupo al iniciarse. Antes de usar el resultado, se confirma una sola vez que el ámbito actual del backend sigue siendo el mismo y que el permiso continúa vigente. Una lectura rechazada al terminar no recupera cupo. Todavía no está conectada a rutas ni a proveedores y no autoriza envíos. No cambia el comportamiento del Asistente actual.

## Riesgos y límites de la propuesta

| Riesgo | Decisión de diseño |
| --- | --- |
| Reidentificación por observaciones raras, secuencias o grupos pequeños | Eliminar identificadores no basta. Mantener el linaje financiero y la prohibición de salida. |
| Composición de varios resultados o consultas | Considerar historial y metadatos parte del contexto; no combinar fragmentos con distintas autorizaciones para evitar una nueva revisión. |
| Instrucciones dentro de documentos, resultados externos o respuestas del modelo | Tratar como datos no confiables. El texto no concede herramientas, amplía el ámbito ni autoriza transportes. |
| Cambio de presupuesto o proveedor mientras está en marcha una ejecución | Comprobar el ámbito vigente antes de cada cruce y cancelar si difiere del autorizado. No reutilizar estado opaco entre conexiones. |
| Detector ausente o con falsos positivos o negativos | Aplicar primero minimización, tipado y linaje. No inferir que un contenido es público porque no haya coincidencias; si falla un control obligatorio, no enviar. |

Las reglas actuales y una posible evaluación de Presidio local se consideran defensa adicional, no un mecanismo para reclasificar datos. La comparación reproducible y cualquier decisión sobre dependencias quedan fuera de esta entrega; no se instala ni se habilita un detector nuevo. Cualquier futura ampliación de la salida exige una decisión independiente del propietario y evidencia de privacidad. Si no puede acreditarse, el análisis de información real permanece exclusivamente local.

## Comprobación por turno y evaluación sintética

El módulo interno private-analysis une el permiso y la pasarela para Ollama. Cada ejecución admite cuatro lecturas, cuatro turnos y 60 segundos de vigencia. Se comprueba el ámbito al iniciar y terminar cada operación. El llamante proporciona la instantánea vigente del servidor. No hay campos para estado opaco, historial del proveedor ni herramientas remotas.

Ejecutar `npx vitest run services/api/tests/private-analysis.test.ts`. Con ocho ejemplos ES/EN las reglas bloquean IBAN, DNI, NIE y contraseña, omiten persona y empresa (dos falsos negativos sobre seis positivos) y aceptan los dos controles públicos. Es una prueba de regresión pequeña, sin valor predictivo para producción.

Se mantienen las reglas TypeScript. [Presidio Analyzer](https://github.com/microsoft/presidio) (MIT) añade Python, modelos lingüísticos ES/EN con licencias y ciclos de actualización propios, memoria y tiempo de arranque. No está instalado y no se atribuyen cifras de detección ni consumo sin medición. Una evaluación externa aislada debería repetir el corpus por idioma, registrar versiones, falsos positivos y negativos, RSS máximo y latencia en frío y caliente. Un fallo del detector obligatorio debe bloquear el envío. Ninguna mejora en reconocimiento autoriza salida privada.
