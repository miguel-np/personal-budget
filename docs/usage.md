# Guía práctica de uso

Esta guía explica cómo orientarte en Personal Budget y cómo interpretar sus resultados. Para conocer todas las capacidades y limitaciones, consulta el [catálogo de funcionalidades](features.md).

## Antes de utilizarla

- Inicia el entorno local y prepara el presupuesto siguiendo la [guía de instalación](installation.md).
- Elige o crea tu primer presupuesto desde Personal Budget según la configuración guiada. Una vez activo, abre **Ver mi resumen** con las preferencias actuales o elige **Personalizar análisis** para cambiarlas.
- Comprueba que el ámbito de cuentas y la divisa son los correctos.
- No confundas una estimación con un saldo bancario disponible.

## Gestionar los datos desde Personal Budget

- En **Configuración → Presupuesto local activo → Crear otro presupuesto**, escribe un nombre nuevo, revisa la divisa y guarda los borradores antes de confirmar. Se abre un presupuesto independiente. Esta opción requiere un servidor local de usuario único y una instalación ordinaria sin selección fija, conexión inicial a un archivo existente ni restricciones de restauración.
- En **Cuentas → Comparar saldos y gestionar cuentas** puedes comparar un extracto con el saldo contable a una fecha, incluidos apuntes pendientes. La comparación no marca operaciones. También puedes organizar grupos, cerrar cuentas con historial o eliminar cuentas vacías. Para cerrar una cuenta con saldo elige otra del mismo tipo y divisa. Se traspasa el saldo total, incluidos apuntes futuros. No se cierran cuentas bancarias vinculadas.
- **Sincronizar cuenta bancaria vinculada** consulta al proveedor ya configurado solo tras revisar y confirmar la operación. Puede añadir o conciliar movimientos. Para una cuenta sin conexión previa, usa un extracto.
- En **Movimientos → Corregir movimientos y gestionar beneficiarios, reglas y programaciones** puedes dividir un apunte simple en 2 a 20 partes, cambiarlo de cuenta, eliminarlo o fusionarlo con otro de la misma página, cuenta, fecha e importe. Desvincula antes los justificantes. No se admiten saldos de apertura, transferencias, apuntes con conciliación bloqueada ni desgloses en estas operaciones.
- Para corregir un traspaso entre cuentas abiertas del mismo tipo y divisa, selecciona **Invertir traspaso** o **Cambiar la otra cuenta de un traspaso**. Elige el apunte que permanece en su cuenta y revisa la dirección resultante. Se requieren las dos partes enlazadas del mismo día, sin categorías ni vínculos protegidos.
- Para **Deshacer desglose**, elige una parte y revisa el total. Se conserva el importe y se quitan las categorías. Solo se admiten partes sin notas propias ni beneficiarios distintos. Para cambiar el número de partes, vuelve a dividir el apunte resultante.
- En **Movimientos → Crear regla de categorización**, Personal Budget sugiere una categoría cuando al menos dos movimientos de la página tienen el mismo concepto importado y esa categoría. Omite conceptos con categorías contradictorias, traspasos o desgloses. Puedes editar la sugerencia y elegir entre coincidencia exacta o parcial. Al confirmar, la regla se guarda en el presupuesto y afecta a futuras importaciones que ejecuten reglas en cualquiera de sus cuentas. Los apuntes anteriores se conservan.
- El mismo panel permite crear, renombrar y fusionar beneficiarios. Puedes crear o quitar reglas simples por texto del concepto importado y programaciones mensuales de importe fijo. Los recordatorios no generan apuntes salvo que marques el registro automático. No ordenan pagos al banco.
- En **Presupuesto → Organizar categorías y arrastres** puedes ocultar y recuperar categorías y grupos, mover categorías entre grupos del mismo tipo y configurar arrastres. Los presupuestos por sobres admiten reservas para el mes siguiente y aplicar una plantilla existente.

También puedes eliminar beneficiarios y categorías de gasto sin uso y grupos vacíos. Si aún hay referencias, conserva el historial y utiliza la opción de ocultar cuando esté disponible.

Antes de confirmar, revisa el resumen. Si el resultado queda sin confirmar, actualiza los datos y comprueba el historial sin repetir el envío. Guarda los demás borradores antes de recargar la página.

## Recorrido recomendado

Para recorrer los menús, abrir los detalles y salir de un diálogo, consulta la [guía de teclado](#usar-la-aplicación-con-el-teclado).

### Configuración guiada

Si no hay un presupuesto activo y aparece uno disponible en el equipo, selecciónalo y pulsa **Activar presupuesto**.

En la primera configuración, con datos de Personal Budget y caché completamente nuevos, puedes abrir un presupuesto que ya exista en el mismo servidor local endurecido, configurado con contraseña y usuario único. En **Usa un presupuesto existente**, elige uno, pulsa **Revisar conexión** y comprueba su nombre antes de **Abrir este presupuesto**. No se crea otro ni se sustituyen datos anteriores. La aplicación comprueba la conexión y, al volver a iniciarla, te pide activar el presupuesto local. No necesitas introducir su identificador de sincronización.

Esta conexión inicial no admite presupuestos cifrados ni nombres repetidos que no se puedan distinguir, no sirve para recuperar datos anteriores ni para abrir un segundo presupuesto que todavía no está disponible en el equipo.

Si el servidor local ya está configurado con contraseña para un único usuario y no contiene presupuestos ni existen datos anteriores, podrás crear el primero directamente en Personal Budget: escribe su nombre, pulsa **Revisar creación**, comprueba el nombre y la moneda configurada y pulsa **Crear presupuesto**. Espera a que se confirme el resultado antes de continuar. Si la conexión no está disponible, utiliza **Actualizar lista** cuando esté lista.

Si la aplicación no puede confirmar la creación o la conexión inicial, no repitas la operación. **Consultar estado** es una consulta de solo lectura y no resuelve una configuración pendiente. Conserva los datos y sigue [Resolución de problemas](troubleshooting.md#4-personal-budget-no-encuentra-el-presupuesto).

Comprueba el nombre del presupuesto activo. Si eliges **Personalizar análisis**, selecciona las cuentas que quieras incluir y la divisa del resumen. La ventana histórica define el periodo inicial de los informes.

El historial incluye el mes en curso. El primer Resumen usa las mismas fechas que la consulta de cobertura del último paso. Allí, comprueba las cuentas incluidas, el número de movimientos y la fecha del último. **Ver detalle de los datos** muestra el resto. Si hay movimientos sin conversión, no se incluyen en los importes del resumen. Las fechas encontradas no garantizan que el historial esté completo. La aplicación no conserva un registro global de extractos/importaciones.

Puedes volver a abrir el asistente desde **Configuración → Revisar configuración inicial**. Completarlo o revisarlo solo guarda preferencias locales; no modifica tus movimientos ni los envía a servicios de IA.

En móvil, **Todas las secciones** muestra cuatro grupos: **Mi dinero**, **Planificar**, **Analizar** y **Herramientas**. También puedes deslizar la barra horizontal del menú. En pantallas estrechas, al bajar por la página aparece una barra inferior con **Inicio**, **Registro**, **Planificar**, **Asistente** y **Más**; Más vuelve al menú completo. La barra se oculta durante la edición de texto y los diálogos. En escritorio, los mismos grupos aparecen en la barra lateral. Con el foco sobre un enlace del menú, pulsa **Inicio** para ir al primer enlace o **Fin** para ir al último. Pulsa **Intro** para abrir la sección.

Abre **Guía de uso** junto al menú para conocer las doce secciones, una a una. Puedes entrar en una sección sin ejecutar operaciones, pausar la guía, omitirla o retomarla cuando quieras. Al terminar u omitirla, **Empezar de nuevo** vuelve al primer paso. El progreso se conserva en el navegador cuando su almacenamiento está disponible; no contiene datos financieros ni se envía fuera.

### 1. Resumen: entiende el periodo

El balance muestra la diferencia entre ingresos y gastos registrados de las cuentas y fechas seleccionadas, no un saldo bancario. Si la fecha actual está dentro del intervalo, se indica **Periodo en curso**. Cuando faltan conversiones, los importes son parciales y la tasa de ahorro, si aparece, usa solo las cifras incluidas.

Abre **Resumen**. Comprueba el intervalo de fechas, las cuentas incluidas y la divisa. Revisa ingresos, gastos, ahorro neto y distribución por categorías. Si los periodos no son comparables, el Resumen conserva los datos actuales y explica por qué no muestra el cambio. Los límites mensuales pertenecen al presupuesto completo y muestran sus importes en la divisa del presupuesto, que puede ser distinta de la divisa de análisis. Si no se conoce, se mantienen los porcentajes sin presentar importes.

Si un total no coincide con tus expectativas, comprueba primero:
- Que estás mirando el mismo periodo.
- Que el ámbito de cuentas es el esperado.
- Que los movimientos tienen divisa conocida y conversión válida.
- Que los traspasos entre cuentas propias no se están interpretando como gasto o ingreso.

### 2. Cuentas: crea cuentas y elige el ámbito del análisis

Abre **Cuentas** y comprueba qué cuentas están abiertas, cerradas o fuera de presupuesto. La preferencia de ámbito permite analizar todas las cuentas abiertas o una selección. Si una cuenta está incluida, **Ver movimientos** abre su historial en el periodo elegido sin aplicar búsquedas ni filtros de categoría usados antes.

Para añadir una cuenta, pulsa **Crear cuenta** y escribe su nombre, tipo, saldo inicial y fecha. Si vas a importar un extracto, utiliza el saldo inmediatamente anterior a su primer movimiento, no el saldo de hoy. Si no había saldo, escribe 0. La divisa es la del presupuesto local, no la divisa de análisis. Pulsa **Revisar nueva cuenta**, comprueba los datos y después **Confirmar y crear cuenta**. La aplicación registra la cuenta y, si el saldo inicial no es cero, el movimiento de apertura en Actual Budget; todavía no importa el extracto.

El saldo inicial representa el dinero o la deuda que ya existía al abrir la cuenta; no es un ingreso o un gasto del periodo. Cuando Actual identifica el movimiento como saldo de apertura, permanece en **Movimientos**, pero queda fuera de los ingresos, gastos, ahorro, estimaciones y avisos de actividad. La cobertura del resumen distingue los saldos iniciales de los traspasos.

Cuando la cuenta aparezca en el listado, puedes ir a **Importar un extracto**. Si utilizas una selección de cuentas, inclúyela expresamente antes de elegirla en la importación. La selección no se amplía sola. Si aparece un aviso de resultado incierto o de divisa pendiente, usa **Comprobar listado de cuentas** y revisa lo registrado; no vuelvas a crear la cuenta sin comprobarlo.

Para cambiar el nombre de una cuenta, pulsa **Cambiar nombre**, escribe el nuevo nombre y elige **Revisar cambio**. Comprueba el nombre, estado, tipo y divisa nativa antes de pulsar **Confirmar cambio de nombre**. El nuevo nombre aparecerá también en el historial; la operación no modifica los movimientos, los saldos, la divisa ni las cuentas seleccionadas para el análisis. Una cuenta cerrada seguirá cerrada. Si no se puede comprobar el cambio, utiliza **Comprobar listado** y revisa el nombre registrado: la aplicación no repite automáticamente la operación.

Para recuperar una cuenta cerrada que todavía existe, pulsa **Reabrir cuenta**, revisa el estado, tipo, divisa nativa y efecto sobre el ámbito guardado, y elige **Confirmar reapertura**. La cuenta conserva sus movimientos y no vuelve a conectar el banco. Con todas las cuentas abiertas, se incluye al reabrirla; una selección explícita se conserva tal como estaba, incluida una cuenta que ya figurara en ella. Si el ámbito cambia, vuelve a revisar antes de confirmar. Si el resultado queda incierto, pulsa **Comprobar listado** y comprueba el estado antes de actuar de nuevo; no se repite automáticamente.

Una selección vacía representa cero cuentas. Si una cuenta seleccionada deja de existir o se cierra, la aplicación puede pedirte que revises la selección en lugar de ampliar el ámbito silenciosamente.

### 3. Movimientos: consulta y registra operaciones

Usa **Buscar** para localizar un movimiento. Abre **Más filtros** para limitar la lista por cuenta, categoría o movimientos sin categoría. **Quitar filtros de esta lista** conserva el texto de búsqueda y el periodo. Para cambiar qué cuentas se usan también en otras pantallas, elige **Elegir qué cuentas se analizan**. Antes de crear o editar un movimiento, comprueba la cuenta, fecha, importe, divisa, categoría y tipo.

**Registrar un gasto de 12,50 €.** En **Resumen → Registrar gasto**, elige una cuenta en euros y una fecha, escribe `-12,50` y un concepto, por ejemplo «Supermercado». Pulsa **Previsualizar** y comprueba la cuenta, la fecha, la divisa y los datos del formulario junto con el resultado. Si algo no cuadra, pulsa **Cancelar**, corrige los datos y vuelve a previsualizar. Nada se registra hasta pulsar **Confirmar y registrar**.

En el registro manual, **Configurar categorías frecuentes** permite marcar las que quieres tener a mano. La elección se guarda en este navegador para el presupuesto activo. **Mostrar todas las categorías** vuelve a abrir la lista completa; **Restablecer todas** y guardar elimina la preferencia. No modifica categorías del motor, movimientos existentes, importaciones ni informes. Si la preferencia no se puede leer, se muestran todas.

Para guardar movimientos en el presupuesto, confirma la operación. Para importaciones CSV/OFX y QFX compatible:
1. Exporta el fichero desde la web de tu banco; no entregues credenciales bancarias a Personal Budget.
2. Abre la importación desde Movimientos y selecciona el fichero local.
3. Revisa el resultado de la previsualización, los signos de importes, las fechas, las cuentas y los posibles duplicados.
4. Corrige o cancela si hay datos incorrectos. Si cancelas, puedes volver a previsualizar sin cargar el archivo ni configurar el mapeo de nuevo.
5. Confirma solo cuando el conjunto sea correcto.

Al buscar en el historial, se conservan los datos de un traspaso o extracto si sigue activa la misma sesión de presupuesto. Revisa de nuevo la previsualización antes de confirmar. Si cambias de presupuesto en otra pestaña, aunque vuelvas al anterior, se rechaza la revisión anterior de un movimiento manual, traspaso o extracto. Pulsa **Recargar aplicación**, comprueba el presupuesto activo y revisa de nuevo la operación. Si estabas confirmando un movimiento manual en ese mismo presupuesto, espera a conocer su resultado. Si quedó incierto, revisa los movimientos registrados y utiliza la acción de recuperación antes de recargar o volver a enviar. Esa recuperación permanece en la sesión abierta de la aplicación; si cierras o recargas la página, comprueba el historial antes de intentar otra vez la operación. No se repite la operación automáticamente. Si no se puede comprobar el presupuesto, no se restaura el borrador anterior.

Consulta [Movimientos e importaciones](transactions-and-imports.md) y [perfiles OFX](ofx-import.md) antes de importar un historial grande. Haz un backup previo.

### 4. Presupuestos: compara lo previsto con lo observado

En **Balance del mes**, el **Saldo del presupuesto** procede de Actual, puede incluir importes de meses anteriores y no es el saldo de tus cuentas. El **Gasto neto** descuenta los reembolsos y puede ser negativo; el importe **Asignado** conserva su signo real. Si no se conoce un importe, no se interpreta como cero.

Revisa la asignación y el gasto neto de cada categoría, que descuenta los reembolsos. El porcentaje de consumo solo se muestra si la asignación es positiva y el gasto neto es conocido y no negativo; un porcentaje no aplicable o desconocido no significa que se hayan respetado los límites. El saldo de la categoría procede de Actual y puede ser negativo aun cuando haya un reembolso neto. Si escribes un nuevo importe y cambias de categoría o de mes, puedes conservar el borrador o descartarlo sin guardar. Para editar una asignación, escribe el importe sin símbolo de moneda y con hasta dos decimales, por ejemplo `1234,56` o `1234.56`. Las alertas locales señalan umbrales configurados; no cambian asignaciones ni envían notificaciones fuera de la aplicación. Si no se puede confirmar un guardado, conserva el importe escrito y pulsa **Comprobar asignación**. Se consulta el mes y la divisa sin guardar de nuevo; revisa el resultado antes de repetir una asignación. Si no puedes comprobarla, puedes cerrar el borrador de forma explícita; esto no revierte un posible cambio y exige una nueva consulta antes de editar.

En Presupuestos, si tus reglas activas de consumo han generado avisos para el mes consultado, verás hasta tres antes de las categorías. Abre la categoría para revisar sus importes; el porcentaje consumido no equivale a un saldo negativo. El resto de avisos y la configuración siguen en Alertas presupuestarias locales.

En **Catálogo de categorías → Gestionar categorías** puedes crear un grupo de gasto, crear categorías dentro de grupos visibles de gastos o ingresos y renombrar grupos o categorías visibles. Elige la acción, comprueba el grupo y el nombre, pulsa **Revisar cambio** y después **Confirmar y guardar**. Al renombrar, el nuevo nombre aparecerá también en los movimientos y presupuestos anteriores; se conservan los vínculos y los importes. No se asigna dinero automáticamente ni se trasladan, ocultan o eliminan categorías. El catálogo completo incluye las categorías históricas ocultas para consultar sus nombres.

Si el cambio no se puede comprobar, utiliza **Comprobar catálogo** y revisa el resultado antes de iniciar otro cambio. La aplicación no repite la operación automáticamente. Si no se conoce su resultado, revisa el catálogo antes de recargar la aplicación.

Si una categoría no tiene presupuesto conocido, no interpretes ese dato como presupuesto cero.

En **Alertas presupuestarias locales**, el importe restante compara la asignación del mes con el gasto neto, sin incluir arrastres. Un reembolso por encima del gasto no constituye un exceso presupuestario. Las reglas de categorías ocultas se conservan pero no se evalúan. Introduce los umbrales monetarios en la divisa del presupuesto con un máximo de dos decimales. Si quieres que el aviso de importe restante use cero, escribe 0; un campo vacío no se guarda como cero.

### 5. Informes: compara y exporta

En **Gasto por categoría**, abre una categoría para ver cuántos movimientos incluye su importe. Usa **Ver datos en tabla** si quieres consultar todas las cifras juntas.

Selecciona un periodo y revisa el periodo de comparación, el ámbito de cuentas y la divisa. Comprueba que la comparación utiliza intervalos equivalentes. Si los periodos usan cuentas distintas, el informe y su exportación muestran los valores disponibles por separado, sin variaciones. Si falta actividad registrada o alguna conversión, el informe y su exportación muestran los importes disponibles con su contexto, pero no calculan variaciones financieras. Un importe parcial no es el total del periodo. Si un periodo seleccionado termina después de hoy, el informe mantiene las fechas elegidas y no ajusta la comparación por los días transcurridos. Selecciona periodos cerrados para evitar esa diferencia de cobertura.

#### Comparar gasto con el IPC (INE)

1. **Prepara la comparación.** Abre **Comparar gasto con el IPC** y vincula una categoría que solo reúna el gasto elegido. Para electricidad o gas natural, usa una categoría de ese suministro en la vivienda principal, sin facturas mixtas. Separa el gas natural de butano, propano y gasóleo. Para agua de red, excluye saneamiento, alcantarillado, otros servicios y agua embotellada.
2. **Revisa las fechas y autoriza.** Elige un mes cerrado para compararlo con el mismo mes del año anterior, o dos periodos de doce meses indicando el último mes del periodo reciente. Revisa las fechas exactas y confirma la categoría antes de autorizar. Solo se consulta la serie pública del INE; la categoría, el mes elegido y tus importes se quedan en tu equipo.
3. **Lee el resultado.** Se muestran el gasto anotado, el índice oficial y una variación ajustada aproximada. En periodos de doce meses se compara la media del IPC de cada periodo. Si faltan movimientos en algún mes o los datos locales no se pueden comparar, no se consulta al INE. Revisa la categoría, las cuentas, el historial, la divisa o los cargos y abonos según el aviso. Si la fuente solo cubre un mes anterior, elegirlo cambia la fecha; debes autorizar de nuevo. El índice nacional no refleja tu tarifa, consumo ni factura.

#### Comparar inflación histórica entre países (Eurostat)

En **Comparar inflación histórica entre países**, elige dos o tres países entre España, Francia y Portugal y un mes de 2023–2025. Pulsa **Autorizar esta consulta a Eurostat**: solo se solicitan las series públicas de esos países, y el mes se elige dentro del archivo en local. El IPCA compara la variación de precios con el mismo mes del año anterior. No indica la inflación actual ni en qué país era más caro comprar. La disponibilidad del archivo con Eurostat está pendiente de confirmación; si falta un dato no se completa la comparación con estimaciones. Consulta la [guía de fuentes estadísticas oficiales](economic-data-gateway.md) para conocer los límites del INE y Eurostat.

#### Exportar el informe

En la exportación:
- PDF: se abre una vista imprimible; selecciona «Guardar como PDF» en el diálogo del navegador.
- XLSX: genera un libro de Excel con hojas de resumen y categorías; el anexo de movimientos es opcional cuando está disponible.
- CSV y XLSX dejan vacíos los importes del resumen cuando el periodo no tiene actividad registrada o no se pudo convertir ningún movimiento. La vista imprimible indica «No disponible». Un cero registrado se conserva como cifra.
- JSON conserva los campos y valores del resumen de la API junto con los datos de cobertura, para su procesamiento.

Mientras se prepara el anexo de movimientos para PDF o Excel, puedes pulsar «Cancelar». Si sales de Informes o cambias el periodo o las cuentas, se cancela la preparación y no se crea el archivo.

Un informe exportado no es un backup restaurable.

### 6. Planificación: revisa candidatos y simulaciones

En **Planificación**, empieza por **Saldo estimado y flujo de caja** para calcular el saldo futuro y consultar los primeros cobros y pagos incluidos. Después, las herramientas se agrupan en **Revisar gastos y ahorrar**, **Organizar mis deudas** y **Explorar más ingresos**. El enlace **Ahorrar** te lleva al diagnóstico presupuestario, sin aplicar cambios. Si falla la consulta de sugerencias, el aviso distingue ese fallo de un resultado sin candidatos. Si hay saldos iniciales registrados en Actual con fecha posterior a la de corte, la proyección te avisa de que no los incluye como cobros o pagos futuros.

En **Simular ingresos extra**, puedes comparar hasta cinco ideas con tus propios supuestos en euros para un mismo mes típico. Añade las ideas que quieras explorar y estima cada una con los datos que conozcas. Las cifras son estimaciones antes de impuestos. Los campos vacíos no cuentan como cero; si introduces un coste inicial, solo afecta al resultado del primer mes. Las ideas se mantienen como borrador durante la simulación. La estimación distingue el margen por venta y las ventas mínimas para cubrir costes en el primer mes y los posteriores; no estima demanda. Si indicas tus horas de dedicación en un mes típico, verás el resultado de ese mes por hora antes de impuestos. No es un salario ni incluye el coste inicial. «Descargar ideas y supuestos» crea un archivo local sin cifrar con los borradores y notas de todas las ideas; revisa con quién lo compartes.

En **Preparar una conversación salarial** puedes ensayar una revisión, una respuesta a una oferta o una objeción de presupuesto. Introduce un hecho que puedas explicar y qué quieres pedir. El guion separa tus hechos y tu objetivo; no consulta fuentes externas ni propone salarios. Si añades una alternativa, escribe solo lo que quieras proponer: se incluye en el guion y en la descarga, no es una nota para tu mínimo privado. Puedes descargar el guion como texto si lo decides. La aplicación no guarda ni envía el borrador.

En **Comparar salarios en privado** puedes anotar sector y experiencia y contrastar el sueldo fijo bruto con una oferta u objetivo. Usa importes en euros de un año completo con la misma jornada. Elige el bruto anual si las pagas no son iguales. La diferencia se muestra al confirmar que las bases son comparables y se retira al editar las cifras. Las notas y los importes de este apartado quedan fuera del guion y del archivo. Usa **Borrar y cerrar la comparación privada** para descartarlos. El cálculo no estima impuestos ni valida salarios de mercado.

En **Validar una idea en 30 días**, anota qué harás, cuánto gastarías como máximo, qué señal de demanda observarás y cuándo seguirás o descartarás la idea. Completa los campos para descargar un archivo de texto en tu dispositivo. Solo contiene lo que escribas en el plan: no incluye datos del simulador ni del presupuesto, y el borrador se pierde al salir o recargar.

- Verifica manualmente cada pago recurrente candidato con el contrato o extracto correspondiente.
- Comprueba la evidencia de una sugerencia de categoría antes de aplicarla.
- Lee los supuestos y advertencias de una previsión antes de utilizarla para planificar.
- En el planificador de deudas, introduce manualmente el saldo, APR inicial y pago mínimo. Añade los cambios de APR con el mes efectivo y el porcentaje indicado por tu contrato; revisa el tipo que aparece en cada periodo del calendario. Selecciona una divisa y un importe adicional explícito. La aplicación no ejecuta pagos ni consulta índices de mercado. «Comparar dos revisiones hipotecarias» contrasta dos revisiones pasadas del mismo préstamo en euros, con el índice, los tipos y las cuotas que indiques. No verifica la serie oficial ni estima pagos futuros. Puedes repetir una referencia ya publicada y escribir cero si esa fue la cuota observada; un dato que falte no se sustituye por cero.
- Si no se puede consultar **Tus deudas**, vuelve a cargar la lista desde ahí. Un fallo de conexión no significa que no haya deudas registradas.
- Si un cargo único se añade a lo que debes, introduce su mes efectivo y su importe en la divisa de la deuda. No lo registres si ya está incluido en el saldo o si lo pagas aparte. El cargo se suma al saldo antes de calcular el interés. Consulta [cómo se aplican los cargos](debt-planner.md#cargos-únicos-añadidos-al-saldo).
- Después de calcular una estrategia, puedes descargar el calendario visible en CSV o Excel. Comprueba la divisa, el método y los supuestos incluidos antes de utilizar o compartir el fichero.

Una previsualización no escribe datos. Cuando una operación requiere confirmación, revisa el cambio antes de aplicarlo.

### 7. Inteligencia financiera y Revisión financiera

En **Inteligencia financiera**, usa **Ver evidencia y criterio** para consultar la regla y la fuente de un hallazgo. El botón de cada ficha indica la sección a la que te lleva, como **Ver informe del periodo** o **Abrir movimientos señalados**. Una variación no explica por sí sola su causa. En Inteligencia y Revisión, la evidencia distingue los importes en la divisa del hallazgo, los recuentos y los porcentajes.

Desde **Resumen > Qué merece tu atención** puedes abrir las señales más prioritarias o preparar una revisión. En la evidencia de un comercio nuevo o un importe inusual, el importe observado se muestra en la divisa del hallazgo, separado de las fechas y los recuentos. Si el periodo de Resumen pertenece a un solo mes y ese mes ya ha empezado, el acceso preselecciona ese mes; no genera la revisión automáticamente.

En **Revisión financiera**, selecciona una revisión semanal o mensual y comprueba si el periodo está completo. Si falta actividad registrada o alguna conversión, no se muestran variaciones. Los importes parciales se marcan y no se usan para mostrar una tasa de ahorro. Mientras el periodo siga abierto, no se indica cuántos hallazgos de la revisión anterior no se detectaron; pueden aparecer más adelante. Al cierre, «No detectados» no significa que estén resueltos. Si cambias la fecha o el tipo, puedes consultar la última revisión generada, pero debes volver a generar antes de marcar o aplazar puntos para la nueva selección. El historial y las decisiones ya guardadas no se borran. La revisión se genera bajo demanda; no crea recordatorios ni tareas en segundo plano.

### 8. Objetivos y Patrimonio

En **Objetivos**, registra metas de ahorro y compromisos que hayas verificado. Los objetivos y simulaciones no ejecutan pagos ni registran movimientos en el presupuesto. Si falla el cambio de mes, pulsa **Reintentar agenda**; el mes nuevo no muestra datos del anterior. Si falla la carga inicial o el cambio de cuentas, vuelve a consultar la planificación desde el aviso general.

En **Patrimonio y documentos**, registra activos, pasivos, valoraciones y justificantes con fecha y procedencia. Una valoración manual no es un precio de mercado garantizado. Introduce el importe sin separadores de miles, con coma o punto para los decimales que admita la divisa del elemento. El formulario no redondea una cifra con demasiados decimales. Protege los documentos y realiza backups.

### 9. Asistente e integraciones opcionales

La comparación de gasto está al inicio. En **Ir a una tarea o consulta** tienes también la revisión del mes y los cargos que se repiten. Abre **Planificar mi dinero** para ver presupuesto, ahorro, deudas e ingresos extra, o **Preguntar o buscar información** para llegar a las consultas. Estos accesos no inician cálculos ni envían datos.

En **Revisar objetivo**, el selector muestra objetivos activos con una estimación para las cuentas y la divisa actuales. Usa **Revisar todos los objetivos** para ir a la lista completa. Elige un objetivo y abre **Comparar otro escenario** para probar una aportación distinta en ese mismo objetivo. Abrir el enlace no calcula ni guarda cambios. Si el objetivo ya no está disponible para las cuentas o la divisa actuales, volverás a la lista de objetivos.

Para explorar un ajuste sin cambiar el presupuesto, abre **Revisar margen del presupuesto**. El diagnóstico usa seis meses completos y solo propone categorías que hayas marcado como flexibles o revisables en Planificación. Puedes abrir los movimientos de la categoría durante el periodo del diagnóstico. El listado usa las cuentas y la divisa vigentes y puede incluir operaciones que no cuentan en la media. Para explorar la propuesta, ajusta el porcentaje y compara el ahorro mensual observado con el escenario. Si los datos ya no coinciden con el diagnóstico, vuelve a cargarlo para revisar las cifras actuales antes de simular. Si hay objetivos de ahorro compatibles, elige uno en el resultado para ver su saldo proyectado con y sin el ajuste y la aportación adicional supuesta. Cada objetivo se simula por separado; no sumes las proyecciones. No se guarda ni se aplica ningún cambio. Si faltan conversiones, abre «Revisar divisas y conversiones». Completa solo las divisas o los tipos de cambio que conozcas y vuelve a cargar el diagnóstico.

Desde **Revisar cargos recurrentes**, abre las fechas de un patrón para consultar los movimientos de su categoría entre el primer y el último cargo observado, si están disponibles. El listado puede incluir otros movimientos de las cuentas incluidas y no filtra por comercio ni divisa. Si el último intervalo se aparta de los anteriores, el detalle lo indica: puede haber cambiado la frecuencia o faltar movimientos en el historial. También puedes abrir todos los movimientos del periodo o ir a **Ver pequeños gastos en Resumen**. Se conservan las fechas y se usan las cuentas incluidas en la configuración global vigente. En Resumen se agrupan cargos de bajo importe y se separan los reembolsos; no todos esos cargos se repiten ni se califican como innecesarios.

En **¿En qué cambió mi gasto?**, elige el mes actual o uno anterior. Si dejas el campo vacío o eliges un mes futuro, la aplicación no inicia la comparación.

Tras una comparación disponible en **¿En qué cambió mi gasto?**, elige **Revisar pequeños cargos y anomalías** para consultar señales del mes seleccionado. Los cargos se muestran en su divisa original. Una operación puede estar en ambos análisis, así que no sumes las cifras. Son señales para revisar, no errores confirmados. La consulta es local y no modifica el presupuesto.

Si no tienes cuentas incluidas, puedes revisarlas antes de pedir un plan a OpenAI, que puede tener coste. Si la revisión local no encuentra cuentas incluidas, abre Configuración desde el aviso, incluye alguna cuenta abierta y vuelve a revisar las cuentas y fechas. La aplicación no inicia el cálculo ni vuelve a enviar el plan automáticamente. Si cambia el ámbito de cuentas mientras estás en el Asistente, el plan público o la plantilla y el mes elegido se conservan; el cálculo y la revisión anteriores dejan de ser válidos. Vuelve a revisar las cuentas, las fechas y la divisa sin solicitar otro plan. Si cambias de presupuesto, incluso si vuelves al anterior, o reinicias la aplicación, la revisión local previa también deja de ser válida. Una consulta aparte al asistente no borra el plan que ya pediste ni lo vuelve a solicitar. Mientras llega su respuesta, puedes leer el plan, pero no iniciar otra operación desde él. Con un modelo OpenAI seleccionado y disponible, puedes elegir **Usar una plantilla local** antes de solicitar un plan público o si prefieres no repetir una solicitud. La plantilla aplica el objetivo elegido sin pedir otro plan a OpenAI; el cálculo local se confirma por separado.

Si en una comparación del Asistente solo un periodo tiene gasto neto registrado y el otro no tiene ingresos ni gastos registrados, puedes ver la cifra conocida en la evidencia local. No se asigna un cero al periodo sin datos ni se calcula una diferencia.

Si un plan público incluye «Referencia mensual», elige un mes natural completo y cerrado. La referencia se basa en los movimientos registrados: no es una previsión. Puedes mantener el mes en curso para las otras operaciones del plan.

Después de confirmar y completar el cálculo local de un plan o una plantilla, puedes descargar los cálculos completos en CSV. El archivo incluye cifras, referencias, periodos, cobertura y el ámbito general (cuentas seleccionadas o todas las cuentas abiertas). Puede incluir nombres de categorías, pero no nombres ni identificadores de cuentas, detalle de movimientos, la pregunta ni el plan. Las cifras aisladas de comparaciones incompletas no se exportan. La aplicación no envía el archivo; revisa con quién lo compartes.

Desde **Planificar deudas**, abre el planificador de Planificación. Ten a mano el saldo pendiente y la divisa, el tipo nominal anual del contrato (no la TAE) y el pago mínimo mensual. Si falta un dato, consúltalo antes de simular. El enlace solo abre la sección: no registra deudas, no inicia una simulación y no realiza pagos.

Desde **Explorar ingresos extra** puedes abrir el simulador de Planificación, sin IA ni cambios en el presupuesto. El enlace no inicia una estimación; introduces tus propios supuestos cuando estés listo.

El **Asistente** es opcional. Selecciona un proveedor y un modelo disponibles para cada consulta. Para explicar resultados del presupuesto, usa una opción local: los datos financieros no salen del equipo. Si eliges un servicio externo para una pregunta general, revisa qué se enviará y confirma solo si el texto es público o sintético. No hay proveedor predeterminado; las funciones financieras funcionan sin IA. Si ningún proveedor está habilitado y configurado, puedes consultar el estado de los servicios desde el Asistente. Para usar información propia con un modelo remoto, abre **Compartir mis datos** y sigue la [revisión de datos personales](privacy.md#compartir-mis-datos).

En **Consultar en local**, los importes son parciales si faltan conversiones o hay entradas positivas sin categoría. El Asistente no muestra una tasa de ahorro con esos datos ni compara periodos cuando alguno tiene esas limitaciones. Clasifica las entradas o revisa las divisas antes de volver a consultar.

En el análisis libre local, puedes abrir **Descargar o imprimir cifras citadas** para guardar los cálculos de la respuesta en CSV o PDF desde el navegador. El archivo conserva el periodo y el ámbito general de cuentas que se usó al calcular, sin nombres ni identificadores de cuentas. Si el ámbito no está indicado, no se presupone que el cálculo incluya todas las cuentas.

Si la pregunta está vacía y ya puedes consultar con el modelo elegido, abre **Ideas para empezar** para completar un ejemplo editable. En local verás preguntas sobre el presupuesto; con un proveedor externo, solo preguntas generales. Elegir un ejemplo no envía la consulta.

La investigación web es independiente y requiere consentimiento por consulta. MCP requiere un cliente compatible y expone herramientas de lectura/simulación. Lee [privacidad](privacy.md), [IA local](local-ai.md), [búsqueda web](web-search.md) y [MCP](mcp.md) antes de activarlos.

### Configuración: cambiar o restablecer las preferencias

En **Configuración → Apariencia y formato regional**, elige el tema y el formato de importes y fechas. Los cambios se aplican al pulsar **Guardar preferencias de interfaz**. Si aún no quieres aplicarlos, no guardes. El formato regional no convierte importes ni cambia la divisa de análisis.

Para recuperar los valores iniciales, abre **Restablecer preferencias de la aplicación**, pulsa **Restablecer preferencias locales** y revisa el aviso antes de confirmar. Esto restablece tema, formato regional, divisa de análisis y alcance de cuentas, sin borrar movimientos, categorías, presupuestos, copias ni archivos CSV ya descargados. Cancela el diálogo si quieres conservar las preferencias guardadas.

En **Configuración → Copias de seguridad y restauración**, pulsa **Comprobar copias locales**. En una instalación Linux aprobada (incluido WSL2), con un presupuesto activo, puedes consultar los archivos reconocidos, su tamaño, última modificación, presencia del comprobante y del archivo de clave. Un inventario parcial o no disponible no significa que no haya copias. La consulta no lee ni comprueba el contenido cifrado, el hash, la validez de la clave ni la compatibilidad; conserva la clave original por separado y no la compartas. Si está disponible **Crear copia cifrada**, revisa el alcance y confirma con **Confirmar y crear copia**. Guarda antes tus cambios pendientes: la aplicación y Actual se detienen temporalmente. La copia contiene todos los presupuestos y el estado local de Personal Budget. Si no se conoce el resultado, pulsa **Comprobar estado** y no repitas la solicitud. Cuando termine, pulsa **Volver a la aplicación**. Si aparece **Revisar restauración**, comprueba el alcance antes de confirmar. Se sustituyen todos los presupuestos y el estado local. Para otras instalaciones consulta la [guía de copias de seguridad](backup-restore.md).

## Usar la aplicación con el teclado

- Usa **Tab** o **Mayús+Tab** para avanzar o retroceder entre controles. Al entrar, puedes usar **Saltar al contenido principal** para pasar del menú a la vista principal.
- Con el foco en un enlace del menú, **Inicio** o **Fin** lo llevan al primer o último enlace. Usa **Intro** para abrir una sección.
- Para consultar las cifras de los gráficos de categorías en **Resumen** e **Informes**, lleva el foco a **Ver datos en tabla** y pulsa **Intro** o **Espacio**. Usa la misma acción para plegarla. En **Objetivos**, despliega **Ver evolución mensual y supuestos** para consultar la proyección en tabla.
- En una confirmación, activa **Cancelar** para salir sin aceptar. Al corregir un gasto sin registrar, vuelve a pulsar **Previsualizar** antes de confirmarlo.

## Cómo interpretar los resultados

- **Ingresos y gastos:** dependen del periodo y de las reglas de clasificación.
- **Transferencias internas:** no son ingresos ni gastos consolidados.
- **Sin clasificar:** significa que el movimiento carece de categoría; no significa que su importe sea cero.
- **Multidivisa:** solo se agregan importes con divisa conocida y conversión válida. Las tasas son manuales/locales.
- **Recurrente candidato:** es un patrón observado, no una obligación confirmada.
- **Previsión o flujo de caja:** es una estimación basada en datos disponibles y supuestos, no una garantía. Si la divisa del cálculo no coincide con la del formulario, revisa la divisa y vuelve a introducir los importes; la aplicación no los convierte automáticamente. Introduce la reserva y el importe del escenario con un máximo de dos decimales; no se redondean al calcular. Si cambias el horizonte, pulsa «Calcular flujo de caja» antes de simular un escenario. Podrás conservar el borrador, ajustar su fecha al nuevo periodo y volver a elegir qué recurrencias hipotéticas incluir. Si falla un nuevo cálculo, se conserva el último resultado disponible con la reserva que realmente usó; editar el campo no cambia esa cifra.
- **Patrimonio:** puede ser incompleto si faltan clasificaciones o valoraciones.
- **IA:** las cifras calculadas por backend deben distinguirse de la explicación cualitativa del modelo.

## Rutina semanal sugerida

1. Importa los movimientos recientes desde **Movimientos → Importar un extracto**.
2. Revisa duplicados y concilia los movimientos con tus registros.
3. Clasifica las operaciones pendientes.
4. Comprueba las categorías con mayor desviación presupuestaria.
5. Revisa los pagos recurrentes candidatos y los compromisos próximos.
6. Actualiza objetivos y valoraciones patrimoniales cuando corresponda.
7. Comprueba que existe un backup reciente y que conservas su clave.

## Si algo no cuadra

No cambies datos al azar. Comprueba periodo, cuenta, categoría y divisa; después revisa [Resolución de problemas](troubleshooting.md). No compartas movimientos reales, saldos ni documentos para solicitar ayuda.
