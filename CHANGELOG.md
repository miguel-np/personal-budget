# Changelog

Este documento conserva el historial de cambios del producto. El estado de issues, el roadmap y las limitaciones de aceptación se mantienen en [GitHub Issues](https://github.com/miguel-np/personal-budget/issues), [Estado de implementación](docs/implementation-status.md) y [Roadmap](docs/roadmap.md), no aquí.

## [Unreleased]

- Movimientos propone reglas editables a partir de conceptos importados repetidos. Puedes elegir coincidencia exacta o parcial y revisar la regla antes de guardarla en Actual desde Personal Budget.

- El lanzador permite restaurar una copia completa compatible sin abrir un presupuesto, con verificación y confirmación de la selección.
- Personal Budget añade lanzador de Windows, revisión del alta pendiente, presupuestos adicionales, gestión de cuentas y beneficiarios, corrección de movimientos simples, traspasos y desgloses compatibles, programaciones mensuales y reglas de categorización (#633).
- Se pueden revisar extractos manuales QIF y CAMT.053 compatibles y sincronizar una cuenta bancaria previamente vinculada con confirmación explícita.

- Compartir mis datos exige otra revisión si cambias el ámbito de cuentas, incluso si después vuelves a la selección inicial.

- La configuración inicial puede abrir un presupuesto existente no cifrado del mismo servidor local endurecido, con revisión explícita y sin crear otro ni sustituir datos previos (#633).
- El plan público o la plantilla local se conservan al ajustar las cuentas; la aplicación descarta la revisión y las cifras anteriores hasta confirmar de nuevo el cálculo (#338).
- El análisis local comprueba las preferencias vigentes tras consultar las cuentas y descarta la evidencia si cambia el ámbito o la divisa durante la ejecución (#336).
- Ajustes distingue las funciones declaradas de las observadas recientemente para cada conexión y modelo de IA, sin iniciar consultas externas.
- El registro manual permite elegir categorías frecuentes por navegador y presupuesto, mostrar todas y restablecer la lista sin alterar los movimientos ni el catálogo (#653).
- Compartir mis datos exige revisar de nuevo una selección presupuestaria si cambia el ámbito efectivo de cuentas, sin perder el borrador cuando se rechaza la autorización (#337).
- Presupuestos y avisos distinguen el gasto neto, los reembolsos, el saldo con arrastres y los importes desconocidos (#659).
- El Resumen ofrece la revisión mensual junto al balance. Los pasos de la revisión enlazan con los movimientos sin categoría, la cobertura de divisas y el informe del periodo.
- Las importaciones manuales con resultado pendiente requieren una nueva revisión aunque se reinicie la API o se abra el extracto desde otro navegador conectado a la misma instalación.

### Seguridad
- La imagen endurecida de Actual 26.12.0 publicada el 26 de diciembre incorpora minimatch 11.0.27 y @isaacs/nonrecursive-glob-match 1.1.13 para corregir [GHSA-p9q2-3w37-w9wr](https://github.com/isaacs/minimatch/security/advisories/GHSA-p9q2-3w37-w9wr) y [GHSA-69rp-mmxg-f33g](https://github.com/isaacs/minimatch/security/advisories/GHSA-69rp-mmxg-f33g). Sustituye el digest anterior para nuevas instalaciones y recuperación completa de copias de la misma imagen y plataforma; no se migran datos de instalaciones anteriores, incluso si indican 26.12.0.
- La instalación, el arranque y la recuperación admiten exclusivamente Actual 26.12.0 endurecido, con una referencia inmutable para AMD64 y ARM64. Los datos y las copias anteriores se conservan; no se arrancan imágenes antiguas como alternativa.
- Las herramientas de desarrollo utilizan minimatch 11.0.27 y @isaacs/nonrecursive-glob-match 1.1.13, con las correcciones de [GHSA-p9q2-3w37-w9wr](https://github.com/isaacs/minimatch/security/advisories/GHSA-p9q2-3w37-w9wr) y [GHSA-69rp-mmxg-f33g](https://github.com/isaacs/minimatch/security/advisories/GHSA-69rp-mmxg-f33g).
- La imagen endurecida de Actual fija tar 8.2.1, que corrige el [aviso GHSA-q375-c72j-q2hj](https://github.com/isaacs/node-tar/security/advisories/GHSA-q375-c72j-q2hj). Se mantiene la validación por imagen y plataforma antes de publicar.
- La imagen endurecida de Actual incorpora Axios 1.23.0, versión corregida para [CVE-2026-144616](https://github.com/advisories/GHSA-26pv-57r2-4g6r).
- Las autorizaciones del Asistente para compartir datos dejan de ser válidas tras cambiar de presupuesto, incluso al volver al anterior.
- La revisión previa al cálculo local de un plan también deja de ser válida al cambiar de presupuesto, aunque vuelvas al anterior, o al reiniciar la aplicación. Se puede revisar de nuevo sin pedir otro plan al proveedor.
- Movimientos rechaza las revisiones de extractos y traspasos de una activación de presupuesto anterior, aunque vuelvas al mismo presupuesto. La aplicación pide recargar y revisar antes de confirmar de nuevo.
- El registro manual también comprueba esa activación. Si una confirmación del mismo presupuesto sigue pendiente o queda incierta, conserva la recuperación sin volver a ofrecer el formulario de una activación anterior.
- Se omiten identificadores internos en los hallazgos de MCP que no los requieren.
- El acceso con Tailscale Serve requiere configurar `APP_ACCESS_TOKEN`. La misma protección está disponible en equipos compartidos.
- Las instalaciones nuevas y el actualizador de Actual usan referencias oficiales fijadas por digest. No se cambian los permisos ni el directorio de datos de una instalación existente.
- Node.js 26.15.1 LTS corrige el [aviso crítico CVE-2026-143945](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability).
- El análisis privado descarta las respuestas pendientes y revoca el permiso si falla una operación o se intenta iniciar otra en paralelo.
- Fastify 5.12.10 incorpora el [parche preventivo de seguridad](https://github.com/fastify/fastify/security/advisories/GHSA-7qrp-hgc9-5878), sin habilitar HTTP/2.

### Añadido
- Inventario de copias locales desde Configuración, con metadatos y presencia del comprobante y archivo de clave en instalaciones Linux aprobadas, sin leer o verificar contenido ni ejecutar copias o restauraciones.
- Reapertura de cuentas cerradas existentes desde Cuentas, con revisión del efecto sobre el ámbito guardado y confirmación explícita, sin alterar historial, selección ni conexiones bancarias.
- Importación directa de extractos QFX compatibles con OFX bancario o de tarjeta, con validación estricta, misma identidad de movimientos y revisión antes de confirmar. Las variantes propietarias o ambiguas se rechazan.
- Primera inicialización explícita del servidor local endurecido desde la instalación de Personal Budget, con contraseña privada generada, verificación de inventario vacío y protección contra repetición. No se restablecen instalaciones existentes.
- El comando `npm run verify:backup -- ARCHIVO` permite comprobar una copia completa antes de restaurar. Consulta [Copias y restauración](docs/backup-restore.md).
- El balance parcial enlaza con la cobertura del periodo e indica cuántos movimientos quedaron sin convertir.
- El análisis libre comprueba los periodos y revoca el permiso al cancelar. Cada inferencia en cola revalida el ámbito y el modelo local.
- El Asistente permite probar capacidades declaradas y ajustar el límite de tokens de una consulta pública.
- El catálogo valida la evidencia de las ocho operaciones de análisis financiero.
- El análisis local puede solicitar hasta cuatro cálculos distintos en varias rondas.
- Una consulta local se puede continuar durante cinco minutos.
- Los planes públicos de conexiones compatibles requieren confirmar el destino y el cuerpo de cada envío. Los resultados permanecen en local.
- Creación del primer presupuesto directamente desde Personal Budget, con nombre y moneda revisados, cuando el servidor local de Actual ya está configurado con contraseña para un único usuario y no existen presupuestos ni datos previos. Una creación incierta no se repite automáticamente.
- Cambio de nombre de cuentas abiertas y cerradas desde Cuentas, con revisión y confirmación explícitas, sin modificar movimientos, saldo, divisa, tipo, estado ni ámbito de análisis.
- Gestión de categorías desde Presupuestos: creación de grupos de gasto, creación de categorías de gastos o ingresos en grupos visibles y renombrado con revisión y confirmación, sin alterar importes ni vínculos del historial.
- La recuperación de un envío de extracto parcial o incierto permite consultar en el mismo formulario el historial de la cuenta y las fechas originales, sin volver a escribir ni certificar qué filas se guardaron.
- Creación de cuentas desde Cuentas, con revisión y confirmación del nombre, tipo, saldo inicial y fecha, seguida del acceso a la importación de extractos CSV/OFX. La selección de cuentas analizadas no cambia automáticamente.
- El Asistente ofrece una plantilla para el objetivo elegido sin solicitar previamente un plan a OpenAI, con revisión y confirmación del cálculo local por separado.
- El Asistente ofrece ideas de preguntas adecuadas al modo elegido, sin enviar consultas ni sustituir borradores.
- La guía de uso opcional explica las doce secciones paso a paso, permite abrirlas y conserva el progreso en el navegador sin modificar datos financieros.
- El Asistente permite revisar el contenido, el proveedor y el modelo antes de autorizar un envío de datos personales. La actividad local muestra metadatos de las consultas y los permisos vigentes de los clientes MCP gestionados.
- Los perfiles MCP gestionados pueden limitar cada herramienta a los campos que el usuario elija.
- Las tarjetas de Objetivos muestran primero el ahorro anotado, la aportación prevista y la estimación fechada, con el detalle del cálculo aparte.
- En Informes puedes desplegar una categoría del gráfico para ver cuántos movimientos incluye, sin abrir la tabla completa.
- En el último paso de la personalización inicial, las cuentas incluidas y los movimientos encontrados aparecen primero; el resto de los datos se puede consultar aparte.
- Los avisos de Inteligencia indican qué sección se abrirá al consultar el detalle.
- La proyección de saldo muestra, si están disponibles, los primeros cobros y pagos del cálculo sin mezclarlos con simulaciones.
- Al terminar la configuración inicial, Resumen orienta hacia el siguiente paso sin abrir un recorrido obligatorio.
- El historial de Revisión permite preparar una semana o un mes sin volver a elegir la fecha. Solo se recalcula al confirmarlo, con los datos y las cuentas incluidos en ese momento.
- La previsualización de extractos muestra el periodo de todas las filas preparadas y, en OFX con una única divisa verificable, sus cargos, abonos y neto antes de confirmar.
- El análisis híbrido permite descargar los cálculos locales completos en CSV, con el ámbito general pero sin nombres ni identificadores de cuentas ni el plan.
- La guía salarial permite comparar el bruto anual de dos remuneraciones sin incluir los importes ni las notas privadas en el guion descargado.
- La revisión de margen del Asistente permite comparar cómo afectaría un ajuste simulado a un objetivo de ahorro compatible, sin reservar ni transferir dinero.
- El simulador de ingresos compara márgenes y ventas mínimas, separa hipótesis de evidencia y permite descargar las ideas en JSON.
- El comparador del IPC admite el suministro de agua de red si se registra separado del saneamiento, el alcantarillado y otros servicios.
- El CSV y el informe imprimible aclaran que la diferencia de gasto no se ajusta por días.
- Planificación incluye un guion local para preparar una conversación salarial con datos propios.
- La comparación de gasto muestra los dos importes registrados junto con su diferencia.
- Los nombres de categoría enlazan a sus movimientos del periodo cuando la categoría está disponible.
- La evidencia del Asistente permite revisar los movimientos del periodo en otra pestaña.
- La evidencia de gasto por categoría compara importes con barras y conserva todos los valores visibles.
- Las cifras citadas por el Asistente se pueden imprimir o guardar como PDF desde el navegador.
- El Asistente muestra las cuentas guardadas y las fechas antes de consultar en local.
- El Asistente permite descargar un CSV local con las cifras citadas, sus periodos y su cobertura.
- La explicación local del Asistente enlaza los cálculos concretos que respaldan la respuesta.
- Las preguntas públicas de OpenAI admiten niveles de razonamiento verificados mediante una prueba sintética voluntaria.
- El análisis incluye gastos por categoría, recurrencias, posibles cargos duplicados y estimación de flujo mensual.
- Se pueden revisar planes públicos de OpenAI y aplicar sus operaciones a los datos locales con confirmación separada.
- El Asistente muestra de qué cuentas y periodos salen las cifras y permite cancelar la consulta en curso.
- El asistente local puede seleccionar operaciones en un primer turno y elegir referencias de evidencia en el segundo. La respuesta muestra solo cifras calculadas por la aplicación.
- El selector de Ollama permite elegir entre varios modelos locales configurados y muestra cuáles detecta Ollama.
- La base interna del análisis privado limita lecturas y turnos al ámbito autorizado y comprueba el destino antes de cada turno.
- MCP permite configurar perfiles de clientes stdio, consultar actividad y revocar sesiones desde la terminal.
- Planificación permite simular y comparar hasta cinco ideas de ingresos extra sin guardarlas ni incorporarlas al presupuesto.
- Planificación permite preparar y descargar un plan de 30 días para validar una idea, sin guardar el borrador ni tocar el presupuesto.
- La terminal permite registrar servidores MCP para consultas públicas por HTTPS con permisos revocables y confirmación por llamada.
- El catálogo interno calcula gastos, diferencias y ahorro hipotético sobre resúmenes locales.

### Cambiado
- Los saldos de cuenta reflejan los movimientos registrados en Actual hasta la fecha de consulta, incluidos los saldos iniciales, sin usar como sustituto el último saldo bancario sincronizado. El saldo inicial excluye los movimientos posteriores a la fecha de corte y un saldo no comprobado se muestra como desconocido.
- El Asistente conserva la precisión de las cifras citadas en su respuesta, igual que en la evidencia financiera.
- La tendencia mensual conserva el mes a la vista al desplazar la tabla y explica cómo consultar los importes de cada gráfica.
- Presupuestos: los avisos porcentuales activos del periodo aparecen antes del listado, con el consumo y umbral configurado, y permiten abrir la categoría sin cambiar asignaciones.
- Presupuestos conserva la asignación cuando la confirmación no es verificable y permite comprobar el importe actual antes de volver a guardar.
- Ajustes diferencia una respuesta local sin verificar de un presupuesto que todavía necesita seleccionarse.
- Ajustes sitúa las cuentas y la divisa del análisis antes del diagnóstico de servicios y mantiene el acceso directo a la recuperación.
- Informes sitúa la exportación junto a la comparativa y el gráfico, antes de las consultas opcionales de índices oficiales.
- Planificación agrupa las herramientas de ahorro, deudas e ingresos por objetivo y mantiene los avisos de sugerencias junto a sus resultados.
- Planificación y Asistente ya no consultan un informe de periodo que no muestran; conservan la divisa de análisis configurada.
- Patrimonio permite buscar y elegir el movimiento que se vincula a un justificante, con opciones avanzadas para registros fuera de la búsqueda.
- Movimientos conserva el borrador de un traspaso o extracto al buscar en el historial, si se comprueba el mismo presupuesto. Antes de confirmar, vuelve a previsualizarlo.
- Desde una cuenta abierta que no está incluida, puedes ir a la selección de cuentas sin cambiarla automáticamente.
- El patrimonio consolidado ajusta la precisión de las valoraciones externas antes de sumarlas a los saldos de Actual.
- Patrimonio respeta los decimales de la divisa original tanto en la última valoración como en su historial.
- Patrimonio comprueba los decimales de cada divisa antes de guardar una valoración, sin redondear lo escrito.
- Inteligencia financiera no muestra explicaciones de IA local de una versión anterior del hallazgo al recalcular los datos.
- Los informes CSV, Excel e imprimibles distinguen los importes sin datos del cero registrado.
- Revisión conserva el foco donde lo hayas llevado mientras termina de actualizarse el historial.
- Objetivos conserva el borrador al volver al formulario y pide permiso antes de perder cambios al abrir otro.
- Objetivos y compromisos respetan el foco si cambias de acción mientras se abre el formulario.
- Ajustes distingue un presupuesto activo sin comprobar de una lista vacía y permite volver a consultar sin perder el foco.
- En Planificación, el escenario de flujo de caja indica que puedes simular un cobro o un pago sin modificar el presupuesto.
- Los avisos de Presupuestos permanecen ligados al mes consultado aunque las respuestas se retrasen.
- Presupuestos destaca el dinero pendiente de asignar y lo distingue de la diferencia entre lo asignado y lo gastado.
- Movimientos destaca «Añadir un movimiento» y distingue registrar un traspaso de importar un extracto.
- En móvil, «Todas las secciones» agrupa los enlaces por lo que quieres hacer, sin añadir pasos.
- Movimientos muestra primero la búsqueda; «Más filtros» indica cuántos filtros de la lista están activos y permite quitarlos sin cambiar el periodo ni las cuentas del análisis.
- El selector del Asistente pone primero las tareas del día a día y permite desplegar aparte la planificación y las consultas.
- En móvil, «Todas las secciones» abre la navegación completa desde cualquier pantalla sin quitar la barra de accesos rápidos.
- En Movimientos, los controles para cambiar categorías aparecen al seleccionar gastos de la página. La exportación sigue disponible por separado.
- En la configuración inicial, puedes reintentar la consulta de cobertura sin cambiar el periodo ni las cuentas.
- La bienvenida permite abrir el primer resumen con las preferencias actuales o personalizar las cuentas, la moneda y el periodo de análisis.
- La configuración inicial permite guardar la divisa del análisis sin modificar la divisa del presupuesto de Actual.
- Informes distingue una variación de gasto inferior a la precisión mostrada de un gasto que no cambió.
- Revisión distingue los hallazgos revisados, aplazados y pendientes, también en el historial.
- Resumen distingue los próximos movimientos de Actual, los compromisos previstos y los patrones con fecha e importe estimados.
- El Asistente abre con la comparación de gasto y agrupa los accesos a tareas y consultas en un índice plegable.
- Ajustes distingue un estado sin comprobar de una conexión no disponible y mantiene el foco al actualizar el diagnóstico.
- El Asistente enlaza con el simulador de ingresos extra sin realizar cálculos ni añadir datos al presupuesto.
- Ajustes distingue un modelo configurado, uno detectado por Ollama y uno que ya respondió en una conexión remota, sin enviar preguntas para comprobarlo.
- El comparador del IPC admite el gas natural de la vivienda principal si se registra en una categoría separada de otros suministros.
- En Resumen, la evidencia de un comercio nuevo o un importe inusual muestra el importe observado en la divisa del hallazgo.
- Si faltan conversiones en la comparación guiada de gasto, el Asistente enlaza a los ajustes de divisas y conserva el mes al volver por el enlace, sin modificar los datos ni reintentar por ti.
- El Asistente muestra el gasto neto registrado de un mes si el otro no tiene movimientos, sin calcular una diferencia ni presentar la ausencia de datos como cero.
- El Asistente muestra el primer mes en que el efectivo estimado limita la aportación prevista a un objetivo de ahorro.
- El enlace a Informes desde un hallazgo conserva el periodo al volver a abrirlo, sin incluir las cuentas en la URL.
- La revisión financiera muestra las fechas de comparación de cada hallazgo de variación de ingresos o gastos y presenta su evidencia monetaria en la divisa de la revisión.
- El comparador del IPC permite contrastar dos periodos completos de doce meses y usar el índice oficial de electricidad de la vivienda principal, además del de alimentación. Si faltan índices, puede sugerir un mes anterior con cobertura oficial sin consultar de nuevo ni autorizar por ti.

### Añadido
- La investigación web permite preparar una consulta con Ollama, OpenAI o un proveedor compatible configurado. Puedes editarla antes de autorizar su envío a SearXNG.
- La aceptación de búsqueda permite iniciar una API aislada sin presupuesto y comprobar qué peticiones prepara para SearXNG.
- Los posibles cargos recurrentes enlazan a los movimientos de su categoría entre el primer y el último cargo observado, cuando están disponibles.
- Las propuestas de ajuste del Asistente enlazan a los movimientos de la categoría durante el periodo del diagnóstico.
- La comparación de gasto del Asistente distingue los periodos elegidos de las primeras y últimas fechas con movimientos registrados.
- La comparación de gasto del Asistente permite abrir los movimientos de una categoría en el mes en que registró más gasto.
- El Asistente permite revisar un objetivo de ahorro activo, separando el ahorro registrado de la estimación y enlazando a su simulación sin modificarlo.
- La revisión de posibles recurrencias enlaza al análisis de pequeños gastos del mismo periodo en Resumen.
- El diagnóstico presupuestario enlaza a los ajustes de divisas cuando faltan conversiones para simular.
- El Asistente explica qué datos preparar y abre el planificador de deudas sin iniciar una simulación.

### Cambiado
- La vista previa de consultas a OpenAI explica antes del envío que la facturación de la API es independiente de la suscripción de ChatGPT.

### Corregido
- El Asistente conserva el resultado de la comprobación de cada modelo al cambiar de selección, sin repetir envíos; las observaciones válidas caducan al cabo de una hora.
- Presupuestos muestra el saldo mensual que calcula Actual, incluidos posibles arrastres, la asignación con su signo real y el gasto neto de reembolsos, sin convertir datos desconocidos en cero.
- La restauración completa se bloquea cuando la caché local de Actual contiene datos no inventariados o no verificables, para evitar que una copia anterior del cliente vuelva a sincronizar cambios sobre el volumen restaurado. Se conservan los datos existentes.
- Resumen y Asistente respetan la precisión nativa de cada divisa en pequeños gastos y descartan desgloses de otras cuentas o periodos.
- El estado del periodo en el resumen de la API tiene en cuenta el desfase horario del navegador.
- La selección manual de un mismo extracto vuelve a pedir revisión tras una confirmación incierta al reabrir la pestaña en el mismo contexto. Consulta los [límites de recuperación](docs/transactions-and-imports.md).
- Los saldos iniciales identificados por Actual permanecen en Movimientos, pero no se contabilizan como ingresos o gastos ni distorsionan el ahorro, las estimaciones o los avisos de actividad. La cobertura distingue esta exclusión de los traspasos.
- La importación CSV avisa cuando varias categorías tienen el mismo nombre en vez de asignar una automáticamente.
- Las vistas imprimibles de Informes, Movimientos y las cifras citadas por el Asistente aplican los estilos locales antes de imprimir, sin relajar la seguridad del navegador. Si la carga falla, no se imprime automáticamente.
- El CSV y la impresión de cifras citadas por el Asistente conservan el ámbito general de cuentas del cálculo, sin nombres ni identificadores de cuentas.
- El chat local del Asistente identifica las entradas sin categoría y las conversiones pendientes como datos parciales; no muestra tasas de ahorro ni compara periodos incompletos.
- Al cancelar un análisis financiero del Asistente, se descarta la operación sin iniciar nuevas lecturas cuando termine la que estaba en curso.
- Los diálogos de confirmación mantienen la identidad común y distinguen las acciones destructivas con texto legible en ambos temas.
- En Movimientos, la confirmación destaca después de revisar un registro, traspaso o extracto. Al modificar o cancelar la revisión, la previsualización vuelve a ser la acción principal.
- La proyección de flujo de caja conserva el desplazamiento horizontal dentro de sus tablas también al simular en tabletas.
- Ajustes distingue las respuestas recibidas de los proveedores remotos sin atribuirles un tipo de consulta ni acreditar capacidades avanzadas.
- El estado de cada modelo distingue su detección local, una respuesta aceptada por el adaptador y las capacidades declaradas por el operador; no presenta una procedencia desconocida como verificada.
- Patrimonio diferencia un fallo de consulta del cálculo de una cobertura incompleta y permite reintentar solo el consolidado, conservando el resto de la sección.
- La tendencia mensual tiene una tabla con nombre accesible, cifras más legibles y barras con contraste en ambos temas.
- El desplazamiento horizontal de la tendencia mensual con las flechas del teclado es inmediato y mantiene visible la gráfica al pasar a ella con Tab.
- Objetivos distingue la fecha de cálculo de la fecha objetivo y no inventa la referencia temporal cuando falta.
- Los escenarios de objetivos se invalidan cuando cambia la planificación, conservando el borrador y requiriendo recalcular.
- Resumen muestra los límites en la divisa del presupuesto y evita presentar importes sin una divisa confirmada.
- Inteligencia financiera: valida los recibos y el historial de clasificación local, y permite consultar el estado ante respuestas inciertas sin repetir la operación.
- El selector de periodo de Revisión muestra opciones breves y conserva la explicación de la semana o el mes junto al campo.
- El borrador manual conserva la fecha y la categoría elegidas en los nuevos selectores al volver a Movimientos.
- La previsualización de Informes explica la escala de los archivos CSV/JSON y que Excel y la vista imprimible siguen los importes de pantalla.
- Al vincular un justificante, la aplicación pide recargar si cambia el presupuesto o actualizar los vínculos si otra operación modificó la lista. No vuelve a guardar automáticamente ni reemplaza los vínculos añadidos entretanto.
- La API local admite guardar vínculos de justificantes de forma condicional; una revisión realizada en otro presupuesto o sobre una lista de vínculos desactualizada no sobrescribe la lista vigente.
- Inteligencia y Revisión muestran los importes, recuentos y porcentajes de la evidencia con los mismos criterios y formato regional.
- Las exportaciones Excel e imprimible de Movimientos respetan la escala monetaria del registro y del análisis en todas las divisas.
- Excel y la vista imprimible de Informes muestran los importes y su anexo con la misma escala monetaria que la aplicación, también en divisas como JPY y KWD.
- Planificación limita la evaluación de la reserva a los cobros y pagos incluidos y permite consultar sus avisos desde el resultado.
- Las capacidades declaradas de un proveedor compatible se identifican como tales, sin presentarlas como verificadas mediante una consulta.
- Al cancelar una consulta remota del Asistente se aclara que el proveedor podría haberla recibido y cobrado, y que no se reenviará automáticamente.
- Los mensajes informativos, de éxito, aviso y error mantienen colores legibles en ambos temas; la información neutra ya no se presenta como un éxito.
- Los mensajes de carga respetan el tema claro u oscuro y mantienen el indicador estático cuando se solicita movimiento reducido.
- Las tablas del informe imprimible se identifican por su encabezado y el formato regional se aplica también a los importes y porcentajes de la vista imprimible.
- Planificación explica qué se calcula aquí y qué no se guarda al simular; Resumen, Informes e Importación muestran recuentos claros para un solo elemento.
- El título de la pestaña identifica la sección abierta sin incluir información del presupuesto.
- Las casillas de selección múltiple de Movimientos tienen una zona táctil mayor sin solaparse con «Editar».
- En Cuentas, el aviso de conversión queda asociado al saldo correspondiente.
- Al volver a Movimientos se conserva el borrador si sigues en el mismo presupuesto, pero debes previsualizarlo de nuevo; si cambias de presupuesto, el borrador no se recupera.
- La edición de movimientos conserva los importes grandes con precisión de unidad menor. Los campos quedan deshabilitados mientras se guarda la revisión confirmada.
- En Patrimonio, las opciones de exportación de justificantes se leen completas en pantallas estrechas sin activar la inclusión de archivos.
- Al registrar un movimiento, la revisión muestra la cuenta, el importe, la divisa y el concepto. Si se edita o cancela, se retira la revisión anterior sin guardar.
- El formato regional cambia las fechas y los importes sin cambiar el idioma de la interfaz, que sigue en español.
- Las cifras de cobertura del Resumen, las opciones de cuenta y el detalle de movimientos e importación tienen mayor contraste en ambos temas.
- En Movimientos, Intro abre la revisión, pero guardar requiere activar la confirmación por separado.
- Cuentas sigue mostrando saldos si falla el informe del periodo y no muestra saldos anteriores si falla su propia consulta.
- La configuración ofrece reintentar si falla la comprobación de conexión, sin saltarse la bienvenida ni perder la ruta de configuración inicial.
- Planificación deja de mostrar el cálculo anterior al cambiar las cuentas y pide calcular de nuevo antes de simular.
- Presupuestos conserva la asignación al reabrir la categoría y pide confirmación si se perdería al cambiar de categoría o mes.
- La evidencia de Inteligencia distingue los umbrales de número de movimientos de los importes y muestra la divisa del hallazgo cuando corresponde.
- Patrimonio ya no pide una valoración para elementos vinculados a una cuenta.
- Configuración lleva al campo de divisa o tipo de cambio que necesita corrección antes de guardar.
- Revisión mantiene el foco si abres la evidencia mientras se guarda una decisión.
- El acceso a Movimientos desde una tarjeta de Cuentas no arrastra búsquedas ni filtros de categoría del historial anterior.
- Volver a editar el mismo compromiso conserva el borrador. El formulario solo pide confirmación si se perderían cambios sin guardar.
- Los borradores de compromisos no se guardan bajo otras cuentas o divisa; se conservan para volver al contexto original o descartarlos.
- Presupuestos avisa de importes mal escritos antes de guardar una asignación; no interpreta separadores o símbolos ambiguos.
- La configuración y el cambio de presupuesto usan el identificador de sincronización de Actual para abrir el presupuesto seleccionado.
- Presupuestos identifica los importes de la última consulta cuando guarda una asignación pero aún no puede confirmar las cifras actualizadas.
- Pequeños gastos muestra el umbral por cargo con la precisión de cada divisa, incluidos el yen y el dinar kuwaití.
- Movimientos ya no atribuye la divisa de análisis a importes cuyo origen es desconocido, tampoco al revisar una edición.
- La búsqueda de Movimientos mantiene el foco y permite seguir escribiendo mientras se actualizan los resultados.
- Resumen y Objetivos conservan los candidatos recurrentes sin mostrar un importe si no se conoce su divisa de origen.
- El Resumen ofrece ir a Movimientos si no encuentra actividad en las cuentas incluidas para un periodo actual o pasado.
- Presupuestos aclara que no se filtra por cuenta y acerca el selector de mes en pantallas pequeñas.
- Inteligencia financiera presenta una sola cabecera para acercar los filtros de hallazgos, especialmente en móvil.
- La navegación móvil mantiene visible el enlace enfocado y su contorno al recorrer las secciones con teclado.
- El balance del Resumen identifica los importes registrados, los periodos en curso y las cifras parciales por falta de conversión.
- La cabecera de Revisión financiera deja más espacio a los controles del periodo en pantallas pequeñas.
- En Patrimonio, el inventario y el consolidado se recuperan juntos sin volver a cargar los justificantes, y los justificantes se pueden reintentar por separado.
- Los accesos a secciones de Planificación tienen una zona pulsable de al menos 44 × 44 píxeles.
- Cuentas no atribuye a una cuenta el motivo que impide calcular el patrimonio completo.
- Los controles de evidencia, previsión y tabla del Resumen tienen un área más amplia para el uso táctil y un foco de teclado visible.
- Si falla el cambio de mes en Objetivos, la agenda ofrece un único reintento sin mostrar movimientos del mes anterior.
- Configuración distingue una búsqueda pública sin comprobar de una búsqueda desactivada.
- La configuración inicial respeta el tema del sistema o el tema guardado en el presupuesto activo.
- Si falla un recálculo del flujo de caja, se identifica el último resultado disponible y la reserva que utilizó.
- Mejora el contraste del indicador de conexión en el tema claro.
- El planificador distingue un fallo al consultar las deudas de una lista vacía y permite reintentar sin salir.
- La preparación del anexo de movimientos se cancela al salir de Informes, cambiar el alcance o pulsar «Cancelar».
- El plan público del Asistente no mueve el foco al terminar si ya estás usando otro control.
- El flujo de caja pide recalcular al cambiar el horizonte antes de volver a simular y conserva el borrador del escenario.
- El Asistente distingue Ollama desactivado, modelo sin instalar y servicio no disponible.
- El Asistente pide elegir un modelo sin mostrar un aviso de caída si el proveedor está disponible.
- El enlace a un escenario de ahorro no mueve el foco si ya estás navegando al terminar la carga.
- El enlace a la conversación salarial abre el guion y lleva el foco a su cabecera. También está disponible desde el Asistente.
- El servidor solo acepta un envío del plan público por cada vista previa válida.
- El plan público avisa del posible coste de la API de OpenAI y exige revisar el contenido antes de reintentar un envío.
- El asistente conserva los enlaces si falla la síntesis local, evita cortar los resultados a mitad de un documento JSON y rechaza borradores de búsqueda que alteran las cifras del tema.
- Informes recupera las fechas de la entrada al retroceder o avanzar por el historial del navegador cuando el enlace incluye un periodo.
- La investigación muestra el host de cada descarga oficial. La aceptación distingue el host del resultado del que sirvió el documento y detecta resultados que incumplen el filtro.
- Las filas de presupuesto y comparación de la revisión financiera mejoran su contraste en el tema claro.
- La revisión financiera distingue la falta de datos de un importe cero y omite la variación cuando no hay cobertura comparable.
- Al salir del Asistente, la aplicación deja de esperar una respuesta pendiente de OpenAI, sin reenviar la consulta.
- El Asistente indica cuánto esperar cuando se alcanza el límite local de consultas a OpenAI y se conoce la espera.
- El Asistente permite volver a comprobar Ollama sin recargar la página ni perder la pregunta escrita.
- El comparador del IPC indica qué revisar cuando la selección o el historial local impiden comparar.
- El comparador del IPC muestra las fechas de ambos periodos antes de autorizar y presenta los meses en un formato legible.
- Si Ollama no puede responder, el Asistente explica qué comprobar y conserva la pregunta para volver a consultar sin cambiar de proveedor.
- El chat local retira los resultados de las cuentas anteriores al cambiar el ámbito y conserva la pregunta para volver a consultar.
- Informes y sus exportaciones señalan los periodos abiertos sin modificar las fechas elegidas.
- Informes y sus exportaciones explican la cobertura y omiten variaciones financieras cuando falta actividad registrada o alguna conversión.
- Al cancelar la previsualización CSV/OFX, se retira el resultado y el foco vuelve al botón de previsualizar.
- El chat local distingue importes parciales y periodos sin importes consolidados del gasto cero registrado.
- El chat local explica por qué no compara si falta actividad registrada o hay movimientos sin convertir en alguno de los periodos.
- El chat local compara los mismos días al analizar el mes en curso; los meses cerrados se siguen comparando completos.
- Los editores de cargos capitalizados y cambios programados de APR conservan el foco del teclado al añadir o quitar filas.
- El Asistente separa la compatibilidad con texto de la configuración y la verificación del modelo elegido.
- Bienvenida mantiene el mismo intervalo de meses en la vista previa y al abrir Resumen tras la configuración.

## [0.1.0] - 2026-12-15

### Añadido
- Configuración inicial guiada para elegir presupuesto, cuentas, divisa y periodo. La instalación local comprueba requisitos y prepara la configuración sin sobrescribirla.
- Resumen con señales prioritarias y acceso al detalle o a la revisión del mes. El Asistente ofrece tareas locales para comparar el gasto, revisar un mes y comprobar posibles cargos recurrentes. También permite revisar categorías flexibles o revisables y simular un porcentaje de ajuste sin guardar ni aplicar cambios.
- Comparación opcional del gasto de alimentación en euros con el IPC oficial del mismo mes un año antes. Solo se consulta la serie pública del INE tras confirmarla; los datos financieros permanecen en local.
- Planificador de deudas con estrategias de amortización, cambios programados de tipo, cargos únicos capitalizados y desglose de pagos, interés y principal, exportable a CSV o Excel. Las simulaciones no modifican Actual.
- Análisis local de pequeños gastos y recurrencias por cuenta, categoría y divisa, con evidencia de fechas y distinción entre cargos observados y estimaciones.
- Proveedores de IA con selección explícita y sin alternativa externa automática. Las consultas externas solo admiten texto público o sintético con confirmación; la búsqueda web tiene un permiso separado.
- MCP local de solo consulta o simulación, con permisos por herramienta denegados por defecto. El proyecto separa las tareas financieras locales de las conexiones externas y aplica límites de capacidad a su API.

### Cambiado
- Interfaz revisada en las doce secciones, con información prioritaria visible, uso móvil, navegación por teclado y ayuda junto a las decisiones. La exportación muestra el alcance antes de generar archivos, y las preferencias solo se aplican al guardar.
- Node.js 26.15.0 LTS y npm CLI 12.2.3. Actual Budget y su SDK apuntan a 26.12.0; Compose conserva el origen de la [actualización segura](docs/safe-updates.md). Las versiones fijadas se detallan en la [tabla de versiones](docs/version-baseline.md).
- Se documentan el arranque local, los recorridos principales y los límites de cobertura y privacidad, sin duplicar el estado de trabajo de GitHub.

### Corregido
- Importación CSV/OFX: validación estricta, identidad estable, conciliación y protección ante colisiones o reintentos tras escrituras parciales o inciertas.
- Las previsiones descuentan los reembolsos categorizados; el patrimonio no presenta un subtotal como completo cuando faltan cuentas cubiertas y conserva las divisas nativas conocidas.
- Las rutas del planificador respetan el presupuesto activo. Se actualizan dependencias con correcciones de seguridad, incluido [Fastify 5.12.9](https://github.com/fastify/fastify/releases/tag/v5.12.9).

## Historial heredado (entradas sin versión asignada)

### Added
- Workspace npm/TypeScript con núcleo financiero, adaptador de Actual Budget, API local y shell web.
- Núcleo financiero determinista con importes en unidades menores, validación de fechas, exclusión de transferencias y normalización de transacciones divididas.
- Adaptador inyectable para la API oficial de Actual, operaciones serializadas y previsualización antes de escribir importaciones.
- API Fastify local con validación de configuración, host loopback, controles de Origin, respuestas saneadas y endpoints de lectura.
- Shell React/Vite y Compose con versión fijada de Actual Budget y puerto limitado a localhost.
- Pruebas unitarias y de API, política de cobertura, CI de auditoría/lint/typecheck/build, smoke test de Docker para Actual y lockfile npm.
- Centro de inteligencia financiera: hallazgos deterministas versionados, comparaciones de periodos equivalentes, prioridad explicada, revisión persistente, filtros, evidencia e IA local opcional.
- Proyección local de flujo de caja, propuestas y simulaciones presupuestarias, y alertas in-app configurables (#73, #83 y #74).

### Changed
- Benchmark de paginación de movimientos ampliado con datasets densos y multicuentas, muestreo de heap y recorrido de páginas sin omisiones ni duplicados en conjuntos estáticos. Los límites de ActualQL y los efectos de cambios concurrentes entre páginas se documentan en [transacciones e importaciones](docs/transactions-and-imports.md).

Las entradas heredadas se han conservado sin asignarles una fecha o versión que no estaba respaldada por el historial disponible.
