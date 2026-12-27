# Catálogo de funcionalidades

Esta guía explica qué puedes hacer en Personal Budget, para qué sirve cada sección y qué límites debes tener presentes. Los nombres coinciden con la navegación de la aplicación.

## Las doce secciones principales

### 1. Resumen

**Para qué sirve:** ver de un vistazo cómo han evolucionado tus finanzas durante un periodo.

Incluye indicadores de ingresos, gastos, ahorro neto y tasa de ahorro cuando el cálculo es válido, además de distribución por categorías y evolución temporal. Los resultados dependen del periodo, las cuentas seleccionadas y la divisa de análisis.

En Inicio también aparece el panel **Pequeños gastos que se acumulan**. Agrupa cargos de pequeño importe por beneficiario, cuenta, categoría y divisa nativa; muestra importes observados, posibles reembolsos, evolución semanal, mensual y anual, y candidatos de recurrencia. El coste anual solo se presenta como estimación cuando el historial, la cadencia y la estabilidad de los importes aportan evidencia suficiente. Los grupos permiten abrir los movimientos fuente; no se mezclan divisas incompatibles ni se confirman suscripciones automáticamente.

**Cómo utilizarlo:** elige el periodo y revisa primero el ámbito de cuentas y la divisa. Si comparas periodos, asegúrate de que ambos tienen una duración comparable.

**Límite:** los traspasos entre cuentas propias no deben interpretarse como ingresos o gastos consolidados. Los importes de divisas incompatibles no se suman sin conversión válida.

### 2. Movimientos

**Para qué sirve:** consultar, buscar, filtrar y gestionar operaciones del presupuesto.

Incluye movimientos, transferencias y operaciones divididas. Permite registrar y editar operaciones y realizar importaciones locales CSV/OFX y QFX compatible con previsualización antes de aplicar los cambios al presupuesto.

**Cómo utilizarlo:** filtra por periodo, cuenta o categoría; revisa los detalles y verifica la previsualización antes de confirmar una importación o modificación.

**Límites:** la aplicación no inicia sesión en tu banco ni descarga movimientos desde el banco. En Linux puedes utilizar la bandeja local descrita a continuación para explorar carpetas donde hayas guardado exportaciones CSV/OFX y QFX compatible. OFX admite perfiles concretos documentados en [Importación OFX](ofx-import.md). La detección de duplicados y la conciliación deben revisarse antes de confirmar lotes grandes.

#### Bandeja local de extractos (Linux)

La bandeja puede explorar periódicamente carpetas locales configuradas en el equipo que ejecuta la API. Añade hasta diez rutas absolutas a `STATEMENT_INBOX_FOLDERS` en `.env` (consulta [Configuración](configuration.md)) y reinicia la aplicación. La configuración por sí sola no concede acceso: en **Movimientos → Importar un extracto** debes activar cada carpeta expresamente.

Mientras está activada, la carpeta se explora cada 30 segundos. La bandeja detecta archivos CSV/OFX y QFX compatible y permite seleccionarlos para analizarlos con el flujo habitual. Activar o explorar una carpeta no importa movimientos: siempre debes revisar la cuenta destino, las filas y advertencias, ejecutar la previsualización y confirmar expresamente la escritura. Puedes pausar o revocar el acceso; después de reiniciar la aplicación, las carpetas vuelven a quedar pausadas. La selección manual sigue disponible en otros sistemas.

Cada exploración está limitada a 2.000 entradas de directorio, 200 extractos y 20 MB en total; cada fichero tiene un máximo de 350.000 bytes. No se recorren subdirectorios ni se siguen enlaces de archivo. Los extractos no se envían a IA ni se solicitan credenciales bancarias. Los resultados parciales o inciertos requieren revisar los movimientos del presupuesto, obtener otra previsualización y confirmar la revisión antes de un nuevo envío.

### 3. Cuentas

**Para qué sirve:** crear, consultar, renombrar y reabrir cuentas existentes en el presupuesto activo y decidir cuáles participan en los análisis.

El ámbito global puede incluir todas las cuentas abiertas o solo una selección explícita. La selección vacía significa cero cuentas, no todas.

**Cómo utilizarlo:** pulsa **Crear cuenta**, escribe el nombre, tipo, saldo inicial y fecha, revisa y confirma. Para un extracto, usa el saldo justo antes de su primer movimiento. Si la cuenta aparece en el listado, puedes ir a la importación. Revisa el nombre, saldo, divisa y estado de las cuentas y ajusta el ámbito de análisis expresamente si es necesario.

**Límite:** el ámbito es una preferencia local que solo controla qué cuentas participan en los informes y cálculos. **Cambiar nombre** requiere revisión y confirmación; conserva el historial, la divisa, el tipo y el estado. **Reabrir cuenta** permite recuperar una cuenta cerrada existente con revisión y confirmación; conserva el historial y la selección guardada. No conecta el banco ni permite cerrar o eliminar cuentas.

### 4. Patrimonio y documentos

**Para qué sirve:** complementar el presupuesto con una visión de activos, pasivos y justificantes.

Permite clasificar cuentas del presupuesto como activo o pasivo, registrar activos y pasivos externos, añadir valoraciones manuales fechadas y guardar documentos privados vinculados a movimientos existentes.

**Cómo utilizarlo:** registra cada elemento con su importe, divisa, fecha y procedencia. Mantén las valoraciones actualizadas y vincula justificantes al movimiento correcto.

**Límites:** una valoración manual no es una operación de inversión ni un movimiento. No se infiere rentabilidad, precio de mercado ni liquidez. Los documentos son privados y deben incluirse en los backups; no los compartas al pedir soporte.

### 5. Informes

**Para qué sirve:** analizar periodos y conservar una copia legible de los resultados.

Incluye informes por periodo y comparación, categorías, ingresos y gastos. La exportación permite generar PDF imprimible, Excel (XLSX), CSV y JSON según el flujo disponible.

**Cómo utilizarlo:** selecciona el periodo, comprueba las cuentas y la divisa y después exporta. En PDF, el navegador abre una vista de impresión: elige «Guardar como PDF».

**Contexto de precios:** «Comparar gasto con el IPC» contrasta una categoría de alimentación, de electricidad o gas natural de la vivienda principal, o de suministro doméstico de agua de red en euros con el índice oficial del mismo mes un año antes, o con la media del índice en dos periodos completos de doce meses. Solo consulta al INE si lo confirmas; no comparte tus datos financieros. Consulta [qué significa la comparación](economic-data-gateway.md).

**Límites:** las exportaciones se generan localmente. Un informe exportado no es una copia de seguridad restaurable del presupuesto.

### 6. Presupuestos

**Para qué sirve:** comparar las asignaciones del presupuesto con el gasto observado y revisar alertas locales.

Incluye:
- **Balance del mes:** saldo del presupuesto calculado por Actual, que puede incluir arrastres; asignación con su signo real y gasto neto de reembolsos. No representa el saldo de las cuentas.
- **Catálogo de categorías:** creación de grupos de gasto y categorías de gastos o ingresos dentro de grupos visibles, y cambio de nombre de grupos o categorías visibles con revisión y confirmación. Los nombres actualizados se muestran también en el historial sin modificar importes ni vínculos.
- **Categorías históricas:** las categorías y grupos ocultos se consultan por separado, con gasto neto de reembolsos, sin edición de asignaciones. Los totales proceden directamente de Actual.
- **Alertas de presupuesto:** reglas y eventos calculados bajo demanda a partir del gasto neto. El porcentaje requiere una asignación positiva y un gasto neto conocido y no negativo. El importe restante corresponde a la asignación mensual, no al saldo con arrastres. Un saldo negativo confirmado se señala por separado; los datos insuficientes no implican ausencia de alertas. Las reglas guardadas de categorías ocultas se conservan, pero no se evalúan mientras estén ocultas. No hay notificaciones push, correo, daemon ni alertas del sistema operativo.
- **Propuestas de mejora:** sugerencias basadas en evidencia, con escenarios, simulación no persistente y registro de decisiones.

**Cómo utilizarlo:** revisa la categoría, el periodo, el importe asignado y el gasto utilizado. Investiga las alertas antes de cambiar una asignación y compara los escenarios de una propuesta antes de decidir.

**Límite:** una alerta o una propuesta no modifica el presupuesto. Los cambios en las asignaciones se confirman por separado. La gestión del catálogo no permite eliminar, trasladar, ocultar ni cambiar el tipo de una categoría.

### 7. Planificación

**Para qué sirve:** detectar patrones y estudiar escenarios futuros.

Incluye:
- **Pagos recurrentes candidatos:** patrones históricos de fechas e importes que podrían corresponder a pagos periódicos.
- **Sugerencias de categoría:** propuestas para movimientos sin clasificar, basadas en evidencia determinista y, opcionalmente, IA local.
- **Previsiones:** simulaciones de cambios de gasto o ingresos con supuestos y horizonte definidos.
- **Ingresos extra:** simulación y comparación opcionales de hasta cinco ideas en euros y plan de validación de 30 días descargable como texto. Los borradores no se guardan ni modifican el presupuesto.
- **Flujo de caja:** proyección de 7, 30 o 90 días con reserva mínima y primera fecha de posible déficit, a partir de movimientos futuros, compromisos y los candidatos recurrentes que selecciones.
- **Planificador de deudas:** registra saldo, APR inicial, cuota mínima, cambios de APR y cargos únicos que se añaden al saldo. Compara bola de nieve, avalancha e híbrida, revisa el calendario mensual y expórtalo a CSV o Excel. Consulta [cómo registrar y simular los cargos](debt-planner.md#cargos-únicos-añadidos-al-saldo).

**Cómo utilizarlo:** revisa las señales y advertencias de cada candidato. Previsualiza las sugerencias y confirma explícitamente las que quieras aplicar.

**Límites:** un candidato recurrente no confirma una suscripción ni garantiza un cargo futuro. Una proyección de caja es una estimación; un saldo inicial desconocido no se trata como cero. Una previsión es una estimación, no una promesa. La IA opcional puede abstenerse y requerir revisión manual.

### 8. Inteligencia financiera

**Para qué sirve:** encontrar cambios o anomalías que merecen atención.

Reúne hallazgos deterministas, comparaciones, anomalías, movimientos sin clasificar y desviaciones presupuestarias cuando existen datos comparables. Cada hallazgo debe mostrar regla, periodo, ámbito, evidencia y limitaciones.

**Cómo utilizarlo:** abre un hallazgo, comprueba sus evidencias y decide si necesita revisión. Puedes registrar decisiones cuando el flujo lo permita.

**Límites:** una variación de gasto no demuestra por sí sola su causa. Los hallazgos no son asesoramiento financiero ni predicciones.

### 9. Revisión financiera

**Para qué sirve:** realizar una revisión guiada semanal o mensual.

Resume el periodo, compara ventanas equivalentes y reúne hallazgos que conviene comprobar. Se genera cuando la persona la solicita.

**Cómo utilizarlo:** selecciona el tipo de revisión y fecha de referencia, lee el corte temporal y comprueba si el periodo está completo antes de tomar decisiones.

**Límites:** no crea tareas en segundo plano ni envía notificaciones. Un periodo que incluye el día actual puede estar incompleto.

### 10. Objetivos

**Para qué sirve:** registrar metas de ahorro y compromisos futuros.

Permite crear y mantener objetivos, supuestos de ingresos/gastos, aportaciones deseadas y compromisos manuales puntuales o recurrentes. Incluye simulaciones de escenarios.

**Cómo utilizarlo:** crea un objetivo, introduce el importe y fecha deseados y revisa los supuestos que utiliza la proyección. Añade compromisos solo cuando los hayas verificado.

**Límites:** crear un objetivo o compromiso no realiza pagos ni registra movimientos en el presupuesto. Las proyecciones dependen de los datos y supuestos disponibles.

### 11. Asistente

**Para qué sirve:** entender en qué cambió el gasto o abrir la revisión del mes sin IA, pedir una explicación de resultados financieros a un modelo local o hacer una consulta general a un servicio externo habilitado.

**Cómo utilizarlo:** en **Asistente**, elige un mes en «¿En qué cambió mi gasto?» y pulsa «Comparar gasto». Verás los periodos y las cuentas, las categorías que más cambiaron y enlaces a los movimientos de cada periodo. En las categorías con gasto registrado puedes abrir el listado filtrado del mes en que fue mayor. Ese listado puede incluir movimientos que no cuentan como gasto. En «Cómo se hizo la comparación» puedes ver la primera y la última fecha con movimientos registrados en cada periodo, si están disponibles. No indican que el historial esté completo. «Abrir revisión mensual» lleva al mes elegido sin generar la revisión por ti. «Revisar cargos recurrentes» muestra patrones del historial por cuenta y divisa, con sus fechas observadas. No confirma suscripciones ni predice cobros. Para consultar a un modelo, elige proveedor y modelo entre las opciones configuradas para esa consulta. No hay proveedor predeterminado ni cambio automático si falla. Si Ollama no detecta el modelo, puedes volver a comprobarlo tras iniciarlo o instalarlo. El borrador se conserva y no se envía al comprobar. Consulta la [configuración de IA](local-ai.md) para ver las opciones disponibles y sus requisitos. «Revisar margen del presupuesto» usa el diagnóstico local para explorar un ajuste en una categoría flexible o revisable y comparar el ahorro neto mensual antes y después. Puedes cambiar el porcentaje sin guardar ni aplicar el escenario.

**Límites:** las cifras las calcula la aplicación. Los datos financieros se mantienen en local salvo que autorices un envío en **Compartir mis datos**. El chat general externo exige texto público o sintético. El asistente puede consultar datos autorizados y preparar borradores. La búsqueda web es un flujo separado. Puedes usar las funciones financieras sin IA.

## 12. Configuración

**Para qué sirve:** ajustar las preferencias de análisis y consultar la configuración de la aplicación.

Incluye preferencias de divisa, ámbito de cuentas y otros ajustes locales que se muestran en la interfaz.

**Cómo utilizarlo:** cambia solo los valores que entiendas y conserva los defaults seguros. Las variables de servicios y proveedores se configuran en el fichero local `.env`, no en el navegador.

### Configuración inicial guiada

Si no hay un presupuesto activo, la aplicación muestra los presupuestos disponibles en el equipo. Elige uno y pulsa «Activar presupuesto». Si los datos de Personal Budget y la caché son nuevos, también puedes revisar y abrir uno existente no cifrado en el mismo servidor local endurecido, con contraseña y usuario único. No se crea otro ni se sustituyen datos anteriores; al volver a iniciar Personal Budget, se activa el presupuesto local de forma explícita. Los nombres repetidos no se distinguen con este método. Si además el servidor no contiene presupuestos, puedes revisar y crear el primero, comprobando el nombre y la moneda configurada.

Una configuración inicial cuyo resultado no se puede verificar queda bloqueada, incluso después de reiniciar; consultar el estado no repite ni resuelve la operación. Este flujo no recupera datos anteriores, no conecta un segundo presupuesto que todavía no está disponible en el equipo y no inicializa el servidor.

Si ya hay un presupuesto activo, la configuración guiada muestra cuál es y permite elegir las cuentas, la divisa de análisis y un historial de 3, 6, 12, 24 o 60 meses. Volver a abrir la guía desde Configuración permite revisar esas preferencias; no cambia el presupuesto activo.

La vista de cobertura informa de cuentas incluidas/excluidas, cuentas y movimientos sin divisa identificable, movimientos sin categoría o conversión y fechas mínima/máxima observadas. Esas fechas describen los movimientos disponibles, pero no demuestran que todos los días o extractos intermedios estén presentes. El historial global de importaciones no se conserva; la aplicación no certifica qué extractos faltan.

La marca de sincronización indica la última sincronización satisfactoria del presupuesto con el servicio local durante esta sesión. Para incorporar movimientos nuevos puedes importar extractos desde Movimientos.

**Límite:** no compartas el fichero `.env` ni publiques la API en una interfaz de red.

## Funciones transversales e integraciones opcionales

| Función | Qué hace | Qué no hace |
|---|---|---|
| Importación CSV/OFX y QFX compatible | Lee ficheros locales manualmente o mediante la bandeja de carpetas configuradas en Linux; previsualiza y confirma registros normalizados. | No solicita credenciales bancarias, inicia sesiones bancarias ni descarga movimientos del banco. |
| Exportación | Genera informes y movimientos en formatos portables. | No crea un backup restaurable. |
| Multidivisa | Convierte importes usando tipos de cambio manuales/locales y fechados. | No consulta cotizaciones automáticas. |
| IA opcional | Permite elegir un proveedor y modelo configurados para el asistente. Algunas tareas, como la clasificación híbrida, requieren una integración local compatible. | No es necesaria para los cálculos ni la gestión básica. Cada envío personal externo exige una revisión independiente. |
| Investigación web | Envía una consulta exacta autorizada a SearXNG y recupera fuentes acotadas. | No envía el contexto financiero ni habilita navegación arbitraria. |
| MCP | Expone herramientas financieras de lectura y simulación no persistente por stdio. | No ofrece shell, SQL libre, filesystem ni escrituras financieras. |
| Copias de seguridad | Consulta el inventario local y crea una copia cifrada desde Configuración cuando la instalación Linux aprobada permite la creación supervisada. | El inventario no verifica contenido, clave ni compatibilidad. La copia requiere confirmación y una pausa temporal. La restauración y la alternativa de creación por comando siguen la guía local. Conserva la clave original por separado. |

## Conceptos que conviene recordar

- **Estimación:** resultado calculado a partir de datos y supuestos; no es una garantía.
- **Candidato:** patrón que requiere confirmación humana.
- **Previsualización:** muestra lo que se va a cambiar antes de confirmar.
- **Confirmación:** acción explícita que permite persistir una modificación.
- **Divisa desconocida:** no se sustituye silenciosamente por EUR ni se suma como si fuera conocida.

Para entender los términos, consulta el [glosario](glossary.md). Para aprender los flujos paso a paso, consulta la [guía de uso](usage.md).
