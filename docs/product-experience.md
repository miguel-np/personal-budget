# Experiencia de producto y recorrido de usuario

**Estado:** especificación funcional propuesta, no implementación.
**Origen:** issue [#219](https://github.com/miguel-np/personal-budget/issues/219).
**Ámbito:** dirección del producto, arquitectura de información, recorridos, lenguaje, hallazgos, estados, privacidad, medición y validación.

Este documento define el resultado de producto que deben desarrollar las siguientes issues. No certifica que las pantallas, flujos o capacidades descritos estén implementados. Cuando se habla de una capacidad existente, se indica dónde está documentada; las brechas y propuestas futuras se mantienen separadas.

## 1. Identidad y promesa

**Personal Budget ayuda a entender qué está pasando con el dinero, detectar qué merece atención y tomar decisiones informadas a partir de datos verificables.**

No debe ser una segunda aplicación de contabilidad ni una colección de gráficos. Su valor diferencial es traducir la información financiera ya registrada en Actual Budget en explicaciones comprensibles, señales revisables y siguientes pasos seguros.

La experiencia debe permitir que una persona sin conocimientos financieros responda, sin aprender primero el vocabulario de la aplicación:

1. ¿Cómo está mi dinero?
2. ¿Qué necesita atención?
3. ¿Dónde se va el dinero?
4. ¿Qué puedo mejorar?
5. ¿Qué compromisos vienen?

La promesa no es que Personal Budget conozca toda la situación económica de una persona ni que detecte cualquier problema. La promesa es explicar con claridad qué datos se han utilizado, qué se puede concluir, qué falta y qué puede comprobar la persona a continuación.

### 1.1. Responsabilidades

| Sistema | Responsabilidad |
|---|---|
| Actual Budget | Fuente de verdad de cuentas, movimientos, categorías y presupuestos. |
| Personal Budget | Interpretar, agregar, explicar y presentar datos; organizar revisiones, planificación y conexiones autorizadas. |
| finance-core | Ejecutar cálculos financieros deterministas y contratos de dominio neutrales. |
| Proveedores de IA | Ayudar a explicar o transformar lenguaje y, con controles, asistir tareas concretas. No son fuente de cifras ni autoridad financiera. |
| Clientes/servidores MCP | Intercambiar herramientas y datos bajo permisos explícitos. No amplían por sí mismos las autorizaciones financieras. |
| Persona usuaria | Decide el ámbito, valida candidatos y confirma cualquier operación que escriba en Actual. |

Actual sigue siendo el único libro financiero. El estado propio de Personal Budget puede conservar preferencias, decisiones de revisión, objetivos, compromisos y metadatos de apoyo, pero no debe crear una copia paralela de los movimientos.

### 1.2. No es

- Un banco, agregador bancario ni servicio de conexión Open Banking.
- Una aplicación de pagos, transferencias o cancelación de suscripciones.
- Una garantía de detección de fraude, estafas o errores bancarios.
- Un asesor financiero, fiscal, de inversión o crédito.
- Un sistema que necesite IA para mostrar cifras, realizar cálculos o explicar conceptos básicos.
- Un servicio cloud ni una aplicación multiusuario por el mero hecho de permitir conectar herramientas.

La información disponible procede de Actual y de datos introducidos o importados por la persona. No se detectan autorizaciones de tarjeta ni cargos en tiempo real antes de que aparezcan en la fuente de datos.

## 2. Personas y necesidades

Los perfiles describen tareas y conocimientos, no segmentos demográficos. Una misma persona puede pasar de un perfil a otro.

| Perfil de uso | Necesidad principal | Riesgo de comprensión que debemos evitar |
|---|---|---|
| Principiante | Entender qué representa cada cifra y qué debe configurar primero. | Interpretar un dato ausente como cero o pensar que la aplicación ya conoce todas sus cuentas. |
| Revisión cotidiana | Saber qué ha cambiado y qué requiere atención. | Recibir demasiadas alertas o confundir variación con problema. |
| Investigador de un movimiento | Reconocer un cargo, investigar un comercio o comprobar una señal. | Que «desconocido» se presente como «fraudulento». |
| Planificador | Entender compromisos, objetivos y posibles escenarios futuros. | Confundir una previsión con saldo disponible o una recurrencia candidata con un contrato confirmado. |
| Usuario de integraciones | Automatizar tareas repetitivas sin perder control de sus datos. | No saber qué proceso, cliente, proveedor o herramienta recibe información o puede escribirla. |

### 2.1. Necesidades transversales

Toda persona debe poder identificar con facilidad:

- Qué presupuesto, cuentas, periodo y divisa están siendo analizados.
- De dónde procede cada cifra y cuándo se calculó.
- Qué datos están disponibles y cuáles no se han podido comprobar.
- Si una cifra es observada, calculada, estimada o proyectada.
- Qué acción es solo una consulta, cuál modifica preferencias y cuál escribe en Actual.
- Qué información permanece local y qué información se transmitiría a otro servicio.

## 3. Principios de experiencia

1. **Explicar antes de exigir decisiones.** La primera aparición de un concepto debe llevar una explicación breve y contextual. El glosario amplía, pero no sustituye la ayuda junto al dato.
2. **Una vista, una pregunta principal.** La pantalla debe tener una finalidad reconocible y una acción siguiente comprensible.
3. **Datos antes que narración.** Las cifras y reglas proceden del backend determinista. La IA nunca sustituye la evidencia ni inventa explicaciones causales.
4. **No ocultar incertidumbre.** Ausente, desconocido, no aplicable, cero e insuficiente son estados distintos.
5. **Prioridad no es certeza.** Una señal urgente puede necesitar revisión aunque su explicación aún sea incierta.
6. **Progresión sin sobrecarga.** Mostrar primero la conclusión breve; permitir abrir evidencia, metodología, supuestos y detalles.
7. **Control humano y reversibilidad.** Una sugerencia no es una orden. Las escrituras requieren vista previa, confirmación y resultado verificable.
8. **Privacidad visible.** La persona conoce los datos que se utilizan, el destino y el propósito antes de autorizar una transmisión.
9. **La IA es opcional.** La experiencia esencial, los cálculos y la revisión funcionan sin Ollama ni proveedores cloud.
10. **Accesibilidad desde el diseño.** La información no depende del color, del movimiento, de un gráfico ni de una interacción exclusivamente visual.

## 4. Arquitectura de información propuesta

La navegación se debe organizar por objetivos, no por el nombre interno de cada capacidad. Como hipótesis para validar:

| Área principal | Pregunta que responde | Capacidades que agrupa |
|---|---|---|
| Inicio | ¿Cómo está mi dinero y qué merece atención? | Resumen, señales, próximos compromisos y accesos rápidos. |
| Revisar | ¿Qué debería comprobar? | Hallazgos, movimientos desconocidos, anomalías y revisión periódica. |
| Entender | ¿Dónde se va el dinero y qué ha cambiado? | Movimientos, categorías, beneficiarios, tendencias, pequeños gastos e informes. |
| Planificar | ¿Qué puedo mejorar y qué compromisos vienen? | Presupuestos, recurrencias, flujo de caja, objetivos, compromisos y simulaciones. |
| Datos y conexiones | ¿Qué información se utiliza y quién puede acceder a ella? | Cuentas, cobertura, divisas, importaciones, IA, MCP y privacidad. |

Las preferencias de presentación y mantenimiento pueden vivir en una sección de configuración contextual. Los detalles de cuentas, movimientos o informes deben seguir disponibles mediante enlaces contextuales, filtros y vistas de detalle aunque dejen de ser destinos principales de navegación.

Esta agrupación no implica eliminar las doce rutas existentes ni cambiar su comportamiento en esta issue. La issue #221 decidirá el rediseño de Inicio; la #220 concretará la configuración inicial y transparencia de datos. El mapa definitivo deberá probarse antes de reemplazar la navegación actual.

### 4.1. Jerarquía de cada pantalla

Cada vista debe poder responder, en este orden:

1. **Qué estoy viendo:** título expresado en lenguaje cotidiano.
2. **A qué se refiere:** periodo, presupuesto, cuentas y divisa.
3. **Qué significa:** resumen en una o dos frases, sin tecnicismos innecesarios.
4. **Qué lo respalda:** datos, comparación, regla y límites disponibles.
5. **Qué puedo hacer:** una acción principal y alternativas seguras.
6. **Qué ocurrirá si actúo:** consulta, cambio local o escritura en Actual; confirmación cuando proceda.

No todas las vistas necesitan mostrar todos los detalles abiertos. Sí deben indicar dónde encontrarlos.

## 5. Recorridos de usuario

### 5.1. Primera puesta en marcha

Este recorrido comienza después de instalar y arrancar la aplicación local. No sustituye a la instalación técnica de Windows/WSL2, Docker, Node.js ni Actual descrita en la guía de instalación.

1. **Comprobar conexión.** Explicar si Personal Budget puede comunicarse con Actual, si el presupuesto está configurado o si el servicio no responde. Ofrecer diagnóstico y reintento sin mostrar secretos.
2. **Identificar el presupuesto.** Confirmar qué presupuesto de Actual se está consultando, sin pedir contraseñas bancarias ni duplicar credenciales.
3. **Elegir el ámbito.** Explicar qué cuentas están incluidas y permitir seleccionar cuentas abiertas. Una selección vacía debe mostrarse como ausencia de cuentas seleccionadas, nunca como «todas».
4. **Elegir la divisa de presentación.** Diferenciar la moneda original de una cuenta de la divisa en la que se presenta un análisis. Advertir cuando falte una conversión.
5. **Comprobar la información disponible.** Mostrar el periodo más antiguo y más reciente que pueda acreditarse, movimientos sin categoría, divisas desconocidas, conversiones pendientes y cuentas excluidas.
6. **Explicar los límites.** Indicar que la aplicación solo ve la información disponible en Actual y no verifica por sí sola el saldo bancario ni los movimientos que todavía no se han importado.
7. **Mostrar una primera lectura.** Resumir qué puede analizarse ya y qué conviene completar, sin obligar a configurar IA o conexiones externas.

La configuración debe poder revisarse y modificarse después. No debe requerir una decisión irreversible ni realizar escrituras en el libro financiero.

### 5.2. Comprensión inicial

La primera lectura no debe lanzar una lista genérica de alertas. Debe explicar:

- Qué periodo cubren los datos.
- Cuántas cuentas participan y cuáles quedan fuera.
- Qué importes están expresados en la divisa seleccionada y qué conversiones se han utilizado.
- Qué partes de los datos están incompletas.
- Qué conclusiones se pueden presentar y cuáles deben esperar.

Cuando no exista historial suficiente, la aplicación debe explicar qué falta y cómo puede aportarse, por ejemplo, mediante una importación manual. No debe inventar una estimación a partir de una muestra mínima.

### 5.3. Revisión cotidiana

1. Abrir Inicio y leer primero los cambios o compromisos que merecen atención.
2. Ver el motivo de cada señal, su periodo y las cuentas afectadas.
3. Abrir la evidencia si necesita entender la comparación.
4. Reconocer, descartar o aplazar una señal, cuando ese flujo exista.
5. Volver a la actividad o planificación relacionada sin perder el contexto.
6. Consultar el resto de indicadores sin que todos compitan por la misma prioridad.

El número de tarjetas o alertas destacadas debe ser reducido y basado en una regla verificable. El resto queda disponible en Revisar.

### 5.4. Investigar un movimiento desconocido

1. Abrir el movimiento desde la señal o desde Movimientos.
2. Ver fecha, importe, divisa, cuenta, beneficiario y categoría tal como constan en Actual.
3. Conocer por qué ha llamado la atención: comercio nuevo, importe atípico, cargos pequeños repetidos o posible duplicado.
4. Ver la fecha, importe, divisa, cuenta, beneficiario y categoría de cada movimiento señalado y abrir esas operaciones exactas.
5. Compararlo con referencias históricas realmente disponibles y revisar las limitaciones de cobertura.
6. Marcar el comercio como reconocido, pendiente o no reconocido, sin alterar el movimiento; consultar y deshacer/rehacer el historial.
7. Cuando proceda, recibir orientación para comprobar el cargo mediante los canales oficiales del banco.

No se afirmará que un movimiento sea fraudulento. La ausencia de coincidencias históricas no es evidencia suficiente de fraude. Personal Budget no ve autorizaciones bancarias ni puede bloquear una tarjeta.

### 5.5. Entender pequeños gastos

La persona debe poder preguntar dónde se acumulan pagos pequeños y repetidos. La vista debe separar:

- Número de cargos e importe total observado en un periodo.
- Evolución y comparación con periodos equivalentes.
- Frecuencia detectada y recurrencia candidata.
- Coste anualizado, solo si se puede derivar de un patrón explícito y etiquetado como estimación.
- Reembolsos, transferencias, divisiones y monedas incompatibles excluidos o tratados según reglas documentadas.

Una suscripción es candidata hasta que la persona la verifique. No se cancelan contratos ni se contacta con comercios.

### 5.6. Planificar

1. Seleccionar objetivo, periodo y divisa.
2. Revisar los datos observados que alimentan el escenario.
3. Separar compromisos confirmados por la persona, candidatos recurrentes y supuestos.
4. Mostrar el resultado proyectado junto con sus supuestos y advertencias.
5. Comparar escenarios sin escribir cambios.
6. Confirmar por separado cualquier operación que en el futuro pueda persistir en Actual.

Los compromisos manuales y las previsiones no son movimientos bancarios ni garantías de que un pago vaya a ocurrir.

### 5.7. Preparar una importación

El flujo de importación debe ser una tarea guiada que explique el origen, el formato, la cuenta de destino, las filas nuevas, coincidencias, errores y resultado. La previsualización y confirmación explícita permanecen obligatorias.

La bandeja local de extractos (#227) ya está integrada. En Linux puede explorar cada 30 segundos las carpetas absolutas configuradas y activadas expresamente por la persona. Detecta CSV/OFX y prepara su lectura con los parsers existentes; no importa movimientos por sí sola. La persona debe seleccionar o confirmar la cuenta, revisar las filas y advertencias, previsualizar y confirmar cada escritura. Los resultados parciales o inciertos requieren conciliación y revisión antes de otro envío. No inicia sesión en bancos, solicita credenciales ni envía extractos a IA. La vigilancia vuelve a quedar pausada tras reiniciar la aplicación.

### 5.8. Usar IA o conexiones MCP

Antes de habilitar una función debe quedar claro:

- Qué tarea realizará y qué alternativa determinista/manual existe.
- Qué proveedor y modelo se utilizarán.
- Qué contexto concreto se transmitiría y a qué destino.
- Si el procesamiento es local o remoto.
- Qué coste o consumo se conoce y qué límites se aplican.
- Qué herramientas estarán disponibles y qué permisos tendrá cada una.
- Cómo desactivar y revocar la integración.

No habrá fallback local-cloud silencioso. Una conexión MCP no implica que el cliente posterior no reenvíe datos a su proveedor. La IA no recibe herramientas administrativas generales, SQL, shell ni acceso libre al filesystem. Las herramientas de escritura financiera quedan fuera de la autonomía del modelo.

## 6. Modelo de datos y presentación de un hallazgo

El contrato actual de hallazgos contiene evidencia, métricas, limitaciones, prioridad y un campo de confianza. La experiencia futura debe distinguir explícitamente tres dimensiones que no son intercambiables.

### 6.1. Naturaleza de la información

| Clasificación | Significado para la persona | Ejemplo |
|---|---|---|
| Observado | Dato leído de Actual o introducido expresamente por la persona. | Movimiento registrado con fecha e importe. |
| Calculado | Resultado determinista derivado de datos observados. | Total de gastos del periodo. |
| Estimado | Resultado aproximado basado en una regla o supuesto. | Coste anualizado a partir de una frecuencia observada. |
| Candidato | Patrón que podría corresponder a una situación real y requiere validación. | Posible pago recurrente o posible duplicado. |
| Proyectado | Resultado futuro condicionado a supuestos explícitos. | Flujo de caja estimado a 30 días. |
| Desconocido / no disponible | Dato que no se conoce o no puede calcularse con la información disponible. | Divisa no identificada o saldo no expuesto por la fuente. |

No se debe convertir una clasificación ausente en cero ni equiparar «no se ha encontrado» con «no existe».

### 6.2. Certeza y prioridad

- **Certeza** expresa la calidad del respaldo de una conclusión, no su importancia. Puede mostrarse como alta, media, baja o no evaluada si el método de asignación está documentado y validado.
- No se mostrarán porcentajes de confianza sin calibración y evidencia estadística que los justifique.
- **Prioridad** expresa cuánto conviene atender una señal según impacto, urgencia y persistencia evaluable.
- La prioridad debe incluir una razón comprensible y no elevarse solo porque el modelo de IA lo recomiende.
- La naturaleza del dato permanece visible aunque exista una certeza alta. Un cálculo exacto sobre datos incompletos no convierte el conjunto en completo.

La implementación puede necesitar una evolución del contrato de hallazgos para separar estos atributos. Esa evolución no forma parte de #219 y deberá tener su propia revisión técnica.

### 6.3. Ficha de hallazgo

Cada ficha debe contener, cuando los datos existan:

| Campo | Qué debe entender la persona |
|---|---|
| Título | Qué ha ocurrido, sin afirmar más de lo que demuestra la regla. |
| Resumen | Por qué se muestra y qué merece comprobarse. |
| Naturaleza | Observado, calculado, estimado, candidato, proyectado o desconocido. |
| Periodo y ámbito | Fechas, presupuesto, cuentas y divisa usados. |
| Impacto | Importe y periodo; anualización separada y marcada como estimación. |
| Evidencia | Valores observados, cantidad de registros, comparación, regla y procedencia. |
| Certeza | Nivel y razón, o «no evaluada». |
| Prioridad | Nivel y motivo independiente de la certeza. |
| Limitaciones | Datos insuficientes, cuentas ausentes, conversiones, excepciones y causas no evaluadas. |
| Siguiente paso | Acción segura, concreta y proporcionada. |
| Estado de revisión | Pendiente, reconocido/útil, esperado, descartado o aplazado, según el flujo soportado. |

La explicación de IA, cuando esté autorizada, se presentará como ayuda narrativa secundaria. No podrá alterar evidencia, importe, prioridad, naturaleza ni certeza calculados por el backend.

## 7. Transparencia y cobertura de datos

La cobertura no es un porcentaje decorativo ni una certificación de que la situación financiera está completa. Debe describir dimensiones observables por separado:

| Dimensión | Información a presentar | Límite que debe explicarse |
|---|---|---|
| Presupuesto | Presupuesto de Actual que se está consultando. | No asumir que todos los presupuestos del usuario están conectados. |
| Cuentas | Cuentas incluidas, excluidas, cerradas y fuera de presupuesto cuando aplique. | Un análisis de cuentas seleccionadas no representa automáticamente todas las finanzas. |
| Historial | Primer y último movimiento disponible, por cuenta si es posible. | El primer movimiento disponible no demuestra que sea el inicio real de la actividad. |
| Actualidad del dato | Fecha del último movimiento y marca temporal de actualización solo si la fuente la proporciona. | Último movimiento no equivale a última sincronización bancaria. |
| Clasificación | Movimientos pendientes de categoría y operaciones divididas normalizadas. | Sin categoría no implica gasto cero ni error del banco. |
| Divisas | Divisa nativa, divisa de análisis y conversiones faltantes o utilizadas. | No sumar divisas incompatibles ni aplicar tasas implícitas. |
| Importación | Ficheros y operaciones con errores, revisión pendiente, resultado parcial o incierto, cuando exista ese registro. | La aplicación no conoce ficheros que nunca se hayan aportado. |
| Historial comparable | Si hay suficientes observaciones para la regla y ventanas comparadas. | No inferir tendencia o ausencia de anomalía con datos escasos. |

Cada dimensión puede tener estados como **disponible**, **parcial**, **insuficiente**, **no disponible** o **no aplicable**. Los criterios exactos se definirán en #220 y en los contratos técnicos correspondientes.

No debe inventarse una «última sincronización» si Actual o el adaptador no proporcionan ese dato. Tampoco se inferirán huecos bancarios de un salto entre fechas de movimientos sin una referencia externa que permita comprobarlo.

## 8. Lenguaje y contenido

### 8.1. Reglas de redacción

- Hablar de «tus cuentas», «tus movimientos» y «periodo» cuando sea inequívoco; explicar «ámbito de cuentas» al introducirlo.
- Preferir «dinero que entra» y «dinero que sale» antes que depender únicamente de «flujo de caja».
- Explicar «beneficiario» como comercio o persona que aparece en el movimiento.
- Sustituir etiquetas internas como «MAD», «AQL», «schemaVersion» o «confidence» por mensajes cotidianos.
- Evitar alarmismo, juicios y recomendaciones categóricas.
- Usar importes con moneda visible y cifras legibles; nunca confiar solo en color o signo.
- Fechar las comparaciones y declarar qué periodo se compara.
- Usar «no disponible» cuando corresponda, en lugar de esconder o poner cero.

### 8.2. Patrones de microcopy

| Situación | Redacción propuesta |
|---|---|
| Movimiento no clasificado | «Este movimiento todavía no tiene categoría. Puedes revisarlo en Movimientos.» |
| Recurrencia candidata | «Estos cargos se repiten con un patrón parecido. Comprueba si corresponden a un pago periódico.» |
| Señal inusual | «Este importe es mayor que los movimientos comparables que tenemos. Revisa si lo reconoces.» |
| Historial corto | «Aún no hay suficientes movimientos comparables para valorar este cambio.» |
| Divisa sin conversión | «No podemos incluir estos importes en el total porque falta una conversión válida.» |
| Proyección | «Este es un escenario estimado con los compromisos y supuestos seleccionados; no es un saldo bancario garantizado.» |
| Datos incompletos | «El análisis utiliza las cuentas seleccionadas. No incluye las cuentas que están fuera de este ámbito.» |
| Sin hallazgos | «No hay señales que cumplan las reglas actuales en este periodo. Esto no demuestra que no existan problemas.» |

### 8.3. Ayuda contextual

La primera aparición de un concepto explica su significado en una frase y, cuando sea útil, incluye un enlace a información ampliada. Los textos de ayuda deben responder una duda real, no repetir la etiqueta del campo. Los detalles poco frecuentes se muestran bajo demanda.

## 9. Estados comunes y recuperación

Las pantallas deben diseñarse para algo más que el caso ideal.

| Estado | Mensaje y comportamiento | Acción segura |
|---|---|---|
| Cargando | Qué se está consultando, sin simular que hay resultados. | Esperar; permitir cancelar cuando el flujo lo soporte. |
| Vacío por ausencia de actividad | Explicar que no hay movimientos en ese periodo o ámbito. | Cambiar periodo o revisar cuentas. |
| Vacío por ausencia de hallazgos | Indicar que ninguna regla ha generado señales con los datos actuales. | Consultar metodología y cobertura. |
| Datos insuficientes | Explicar qué condición o historial falta. | Aportar historial o acotar la conclusión. |
| Cobertura parcial | Mostrar qué cuentas, fechas, divisas o categorías faltan. | Revisar configuración o datos. |
| Desconectado / no configurado | Distinguir servicio no disponible de presupuesto no configurado. | Diagnóstico y reintento; no mostrar cifras antiguas como actuales sin fecha. |
| Error | Explicar qué operación falló en lenguaje común. | Reintentar si es seguro, corregir la entrada o consultar diagnóstico. |
| Resultado parcial | Mostrar qué se completó y qué no. | Revisar elementos pendientes; no afirmar éxito completo. |
| Resultado incierto | Explicar que el resultado no pudo confirmarse. | No repetir una escritura a ciegas; recuperar y conciliar primero. |
| Permiso denegado | Explicar qué herramienta o dato no está autorizado. | Revisar el permiso; no ampliar permisos automáticamente. |
| IA no disponible | Mantener visible el cálculo y ofrecer alternativa manual. | Continuar sin IA o revisar proveedor/configuración. |

Un estado vacío no debe sustituir a un error; una lista sin resultados no debe ocultar que los datos no pudieron cargarse. Los mensajes de error no exponen tokens, rutas privadas, SQL, respuestas completas del proveedor ni extractos.

## 10. IA multiproveedor, MCP y automatización

La arquitectura debe ser agnóstica al proveedor y no tendrá proveedor predeterminado. OpenAI API será la primera integración cloud de validación y Ollama seguirá como alternativa local; el usuario elige proveedor/modelo por tarea.

### 10.1. IA multiproveedor

- Proveedor, modelo y modo local/remoto deben ser identificables por tarea; no existe proveedor predeterminado.
- Toda salida de contexto pasa por el Privacy Gateway backend, que evalúa confidencialidad, confianza, procedencia, destino y finalidad.
- Mostrar finalidad, clasificación y resumen del contexto que se enviará, destino, coste conocido y límites antes de cada transmisión externa.
- Consentimiento específico y granular: autorizar una tarea no autoriza todas las demás.
- Sin fallback cloud silencioso cuando Ollama falle o no esté disponible.
- No existe proveedor predeterminado: la persona selecciona proveedor y modelo para cada tarea.
- OpenAI se ofrece para preguntas públicas/sintéticas confirmadas, sin consultar ni transmitir el contexto financiero local.
- Credenciales y llamadas externas se gestionan en backend; no se exponen claves al navegador.
- Funciones básicas y cálculos siguen operativos cuando falla IA.
- Respuestas de IA se consideran contenido no confiable y no modifican datos financieros.

### 10.2. Direcciones MCP distintas

Deben explicarse como dos capacidades diferentes:

1. **Clientes MCP que se conectan al servidor de Personal Budget (#225).** El usuario permite herramientas exactas, conoce qué datos expone cada una y puede revocar permisos. El cliente puede reenviar las respuestas a su propio proveedor; esa frontera se explica antes de conectar.
2. **Personal Budget que se conecta a servidores MCP externos (#226).** Cada servidor se registra y autoriza por separado. Sus herramientas y respuestas son externas y no confiables. Deben limitarse red, destinos, argumentos, tiempo, tamaño y concurrencia; los secretos se gestionan en backend.

No se permiten comodines de permisos, ejecución arbitraria de comandos, shell, SQL libre ni acceso irrestricto a ficheros. Ningún servidor externo obtiene permiso para escribir en Actual sin un diseño y aprobación separados, y la IA no confirma operaciones.

### 10.3. Automatización de extractos (#227)

La bandeja local de extractos CSV/OFX (#227) está implementada para carpetas configuradas en Linux. La vigilancia es local y revocable; no equivale a una conexión bancaria:

- Observar únicamente directorios locales autorizados y revocables.
- Identificar formato y cuenta destino propuesta.
- Validar y previsualizar antes de escribir.
- Reutilizar la lógica existente de importación, deduplicación e idempotencia.
- Distinguir nuevo, preparado, requiere revisión, parcial, incierto, confirmado e importado.
- No reintentar resultados inciertos sin reconciliación.
- No pedir credenciales bancarias, iniciar sesión en la web del banco ni enviar extractos a IA.
- Mantener la confirmación explícita de escritura.

La exploración periódica no descarga datos del banco ni confirma importaciones. Esta especificación no autoriza pagos, transferencias, Open Banking ni importaciones silenciosas.

## 11. Accesibilidad, responsive y confianza

Objetivo: diseñar y validar frente a WCAG 2.2 AA, sin declarar conformidad hasta disponer de evidencia automatizada y manual.

Requisitos de diseño:

- Estructura semántica y jerarquía de encabezados coherente.
- Navegación, formularios, filtros, tablas, diálogos y gráficos utilizables solo con teclado.
- Foco visible, orden lógico, destino enfocado visible tras navegación y retorno de foco desde diálogos.
- Etiquetas programáticas, instrucciones asociadas y errores ligados a los campos.
- Estados dinámicos anunciados sin duplicar mensajes ni inundar el lector de pantalla.
- Contraste mínimo aplicable: 4,5:1 para texto normal y 3:1 para texto grande y componentes gráficos relevantes.
- No depender exclusivamente del color, del sonido o de la animación.
- Movimiento reducido respetado.
- Reflow y legibilidad al 200 % y 400 % de zoom; sin pérdida de contenido o acciones.
- Tablas y datos de gráficos con alternativa textual accesible.
- Objetivos táctiles adecuados y consistentes con el sistema de diseño del repositorio.

Las pruebas automatizadas existentes en Playwright son regresiones útiles, no certificación WCAG completa. La revisión manual con NVDA o VoiceOver, teclado, contraste de estados, zoom real y tareas completas permanece necesaria y se registra en #196.

## 12. Prototipos funcionales de baja fidelidad

Los siguientes esquemas expresan jerarquía y contenido, no colores, estética definitiva ni componentes aprobados.

### 12.1. Inicio

1. **Contexto:** «Tu situación» · fecha de cálculo · periodo · cuentas incluidas · divisa.
2. **Atención:** hasta tres asuntos priorizados; cada uno explica motivo, impacto, certeza y acción.
3. **Cómo está el dinero:** entradas, salidas y diferencia neta del periodo, con comparación cuando sea válida.
4. **Dónde se va:** categorías y comercios con importe, número de operaciones y alternativa tabular.
5. **Qué viene:** compromisos confirmados, recurrencias candidatas y proyección claramente separada.
6. **Calidad de la información:** cuentas y periodos no incluidos, divisas pendientes, historial limitado.
7. **Acciones:** revisar movimiento, explorar gasto, planificar o completar datos.

### 12.2. Ficha de revisión

1. Título neutro de la señal.
2. «Por qué aparece» con regla y comparación.
3. «Qué sabemos» con evidencia y procedencia.
4. «Qué no sabemos» con datos ausentes y limitaciones.
5. Impacto observado separado del estimado.
6. Prioridad y certeza mostradas por separado.
7. Acción siguiente: reconocer, investigar, marcar esperado, descartar o aplazar cuando el contrato lo permita.

### 12.3. Datos y conexiones

1. Presupuesto y cuentas conectados.
2. Periodo y divisa de análisis.
3. Calidad/cobertura disponible por dimensión.
4. Importaciones pendientes y su estado.
5. Proveedores de IA: finalidad, modelo, destino, datos transmitidos y consumo.
6. Clientes/servidores MCP: origen, herramientas concedidas y revocación.
7. Historial de autorizaciones, sin conservar contenido financiero innecesario.

## 13. Inventario: reutilizar, reorganizar y construir

| Capacidad o superficie | Estado observado | Decisión de producto |
|---|---|---|
| Resumen, periodos y comparativas | Integrada en la shell web y dashboard. | Reutilizar como base de Inicio; mejorar contexto y jerarquía en #221. |
| Ámbito global y divisa de análisis | Preferencias y controles existentes. | Reutilizar; integrar en el recorrido inicial y explicar impacto en #220. |
| Cuentas y movimientos | Consultas y gestión conectadas a Actual. | Mantener como vistas de detalle accesibles desde objetivos. |
| Inteligencia financiera | Hallazgos deterministas, evidencia, limitaciones, revisión y métricas locales de feedback. | Reutilizar el motor; revisar semántica de naturaleza, certeza y prioridad en una issue técnica si hace falta. |
| Revisión periódica | Flujos semanales/mensuales bajo demanda. | Reutilizar dentro de Revisar; no presentarla como monitor en segundo plano. |
| Recurrentes, presupuestos y planificación | Candidatos, propuestas y simulaciones existentes. | Reorganizar dentro de Entender/Planificar; conservar sus advertencias. |
| Flujo de caja y compromisos | Proyección y datos manuales con supuestos. | Reutilizar y hacer más visible la separación entre observado y proyectado. |
| Objetivos y patrimonio | Capacidades existentes con datos propios. | Reubicar contextualmente, sin duplicar el libro de Actual. |
| Importación CSV/OFX | Selección manual y bandeja local Linux, con previsualización, confirmación, deduplicación y recuperación. | Mantener un único flujo de importación; no iniciar sesión en bancos ni importar sin confirmación. |
| IA Ollama | Asistente local opcional y explicaciones limitadas. | Mantener opcional; #224 define la plataforma multiproveedor y el consentimiento remoto. |
| MCP servidor local | Herramientas autorizadas explícitamente por nombre, consulta/simulación. | Reutilizar para #225; no confundirlo con ser cliente de servidores externos. |
| Onboarding dentro de la aplicación | No hay un recorrido inicial de producto completo descrito en la documentación funcional. | Diseñar e implementar mediante #220. |
| Centro único de calidad/cobertura | La información existe dispersa y ciertos límites están documentados; no hay una vista unificada que cubra todas las dimensiones propuestas. | Definir datos acreditables y brechas en #220. |
| Inicio orientado a las cinco preguntas | El dashboard ya reúne algunas señales pero no la arquitectura de experiencia completa. | Rediseñar mediante #221. |
| Agrupación y coste acumulado de microgastos | Integrado en PR #222: análisis determinista de cargos pequeños por beneficiario, cuenta, categoría y divisa nativa; evolución semanal, mensual y anual, reembolsos, recurrencias candidatas y panel en Inicio. | Mantener separados importes observados y estimaciones; solo anualizar con historial suficiente, cadencia estable y variación acotada; no mezclar divisas incompatibles ni confirmar suscripciones automáticamente. |
| Revisión de movimientos desconocidos | #223 incorpora comercios nuevos, importes atípicos, cargos pequeños repetidos y duplicados, con contexto de operaciones y clasificación local reversible. | Mantener explicaciones y límites visibles; no etiquetar fraude confirmado ni actuar sobre el libro. |
| Plataforma de IA multiproveedor | El asistente integrado utiliza Ollama; no existe una capa multiproveedor de producto descrita como integrada. | Diseñar/implementar por #224, con privacidad explícita. |
| Conexión guiada de clientes MCP | Servidor MCP existente; la conexión de clientes concretos sigue necesitando configuración manual. | #225. |
| Personal Budget como cliente MCP | No existe como capacidad integrada. | #226, tras aprobar límites de confianza y red. |
| Bandeja local de extractos | Integrada en #227: vigilancia revocable de carpetas Linux configuradas, CSV/OFX, estados recuperables y confirmación explícita. | Mantener límites de lectura, privacidad local, pausa por defecto tras reinicio y conciliación de resultados inciertos. |

## 14. Métricas de comprensión y utilidad

La medición debe evitar telemetría de terceros por defecto. Primero se validará mediante sesiones moderadas y fixtures financieros sintéticos; cuando exista instrumentación local, debe ser opt-in, mínima y documentada.

| Métrica | Qué comprueba | Método inicial |
|---|---|---|
| Éxito de tarea | Si una persona completa una tarea sin ayuda ni errores críticos. | Prueba guiada con tareas representativas. |
| Comprensión de cifras | Si distingue periodo, cuentas, divisa y significado del importe. | Preguntas de interpretación después de cada tarea. |
| Comprensión de incertidumbre | Si diferencia observado, estimado, candidato, proyectado y desconocido. | Escenarios con datos completos e incompletos. |
| Interpretación de prioridad | Si entiende qué debe revisar primero y por qué. | Ordenar señales de impacto y certeza distintos. |
| Confianza calibrada | Si la confianza que expresa coincide con la evidencia real. | Escala breve antes/después y comprobación de respuestas erróneas. |
| Carga cognitiva | Si la cantidad de información y decisiones resulta manejable. | Observación de tareas, abandonos y valoración subjetiva. |
| Utilidad de hallazgos | Si las señales ayudan a detectar algo que merece revisión. | Feedback explícito y evaluación independiente con conjuntos etiquetados. |
| Recuperación | Si entiende un error y puede volver a un estado seguro. | Pruebas de desconexión, importación parcial y permisos denegados. |

No se fijan umbrales de aprobación numéricos arbitrarios en este documento. El plan de investigación debe definir muestra, tareas, criterio de éxito, preguntas y umbrales antes de ejecutar el estudio. Las métricas locales de feedback de hallazgos no deben presentarse como precisión estadística de los detectores.

## 15. Decisiones y cuestiones pendientes

### Decisiones que sí quedan fijadas

- Actual Budget permanece como fuente única de verdad de cuentas, movimientos, categorías y presupuestos.
- Las operaciones básicas de comprensión y cálculo no dependen de IA.
- Los datos ausentes no se rellenan con cero.
- Observado/calculado/estimado/candidato/proyectado/desconocido son naturalezas distintas.
- Certeza y prioridad son dimensiones separadas.
- Los resultados financieros deben conservar evidencia, ámbito, periodo, divisa y limitaciones.
- La IA multiproveedor será neutral respecto a marcas y nunca recibirá datos financieros remotos por defecto.
- MCP opera mediante permisos explícitos; sus dos direcciones se diseñan por separado.
- Las importaciones bancarias automatizadas empiezan con ficheros locales y requieren confirmación explícita.
- Ninguna automatización realiza pagos, transferencias ni modificaciones financieras autónomas.

### Decisiones que requieren validación o issue posterior

- Nombres definitivos, agrupación y orden de navegación.
- Criterios de cobertura, antigüedad y suficiencia del historial por tipo de análisis.
- Semántica y eventual migración del contrato de hallazgos para separar naturaleza y certeza.
- Qué datos de actualización/sincronización expone realmente cada fuente.
- Cómo presentar el proveedor, contexto y coste de cada tarea de IA.
- Modelo de permisos, registro y revocación de conexiones MCP.
- Interacción exacta y recuperación de la futura bandeja de extractos.

Las cuestiones anteriores no deben resolverse mediante supuestos escondidos en la implementación. Si afectan a contratos, almacenamiento, privacidad, permisos o escritura en Actual, requieren issue y aprobación propias.

## 16. Secuencia de trabajo derivada

| Issue | Resultado esperado | Condición de entrada |
|---|---|---|
| #220 | Onboarding, selección de ámbito/divisa y transparencia sobre cobertura y límites. | Esta especificación; comprobar qué datos pueden acreditarse con fuentes reales. |
| #221 | Inicio organizado en torno a las cinco preguntas, con pocos asuntos prioritarios. | Modelo de experiencia y decisiones de #220. |
| #222 | Análisis determinista de pequeños gastos, recurrencias y coste acumulado; integrado mediante PR #222 y panel en Inicio. | Mantener evidencia de origen, separación observado/estimado y límites; coordinación visual restante dentro de #221. |
| #223 | Revisión comprensible de movimientos desconocidos y señales sospechosas. | Separación entre desconocido, candidato y fraude no demostrado; coordinar con #222. |
| #224 | Plataforma de IA multiproveedor, selección por tarea y control de datos transmitidos. | Contratos y consentimiento; no habilitar transmisión financiera remota por defecto. |
| #225 | Conexión guiada de clientes MCP al servidor local existente. | Catálogo de herramientas, permisos exactos, revocación y frontera de confianza. |
| #226 | Personal Budget como cliente de servidores MCP externos. | Arquitectura, controles de red/SSRF, autorización, límites y tratamiento de respuestas externas. |
| #227 | Bandeja local de extractos CSV/OFX integrada en Linux, con preparación y recuperación seguras. | Capacidad entregada en PR #242; mantener previsualización, idempotencia, conciliación y confirmación explícita. |

Cada issue mantiene su propio alcance y aceptación. Esta especificación no aprueba la implementación automática de todas ellas, no introduce dependencias entre líneas que no estén justificadas y no autoriza ampliar permisos.

## 17. Criterios de aceptación de esta especificación

- La identidad del producto y sus límites quedan expresados sin prometer capacidades inexistentes.
- Los cinco objetivos del usuario estructuran la arquitectura de información propuesta.
- Los recorridos cubren primera puesta en marcha, comprensión, revisión, investigación, pequeños gastos, planificación, importación e integraciones.
- Naturaleza de la información, certeza y prioridad se definen como dimensiones independientes.
- La ficha de hallazgo explica evidencia, periodo, ámbito, impacto, limitaciones y siguiente acción.
- Los estados vacío, carga, error, cobertura parcial, insuficiencia e incertidumbre tienen un tratamiento diferenciado.
- La privacidad de IA, las dos direcciones MCP y las automatizaciones bancarias quedan delimitadas.
- Se identifica explícitamente qué capacidades existentes deben reutilizarse, qué debe reorganizarse y qué falta.
- Se definen métricas y un método inicial de validación sin telemetría externa por defecto.
- Se conserva el objetivo WCAG 2.2 AA y se distinguen regresiones automáticas de aceptación manual.
- No se modifica código, modelo de datos, permisos ni comportamiento financiero como parte de #219.

## 18. Referencias del repositorio

- [Arquitectura](architecture.md)
- [Privacidad y flujo de datos](privacy.md)
- [Seguridad](../SECURITY.md)
- [Guía de uso](usage.md)
- [Catálogo de funcionalidades](features.md)
- [Glosario](glossary.md)
- [Sistema de diseño y accesibilidad](design-system.md)
- [Centro de inteligencia financiera](financial-intelligence.md)
- [Importaciones CSV/OFX](transactions-and-imports.md)
- [MCP y permisos](mcp.md)
- [Política de alcance](scope-policy.md)
- [Aceptación manual transversal](https://github.com/miguel-np/personal-budget/issues/196)
