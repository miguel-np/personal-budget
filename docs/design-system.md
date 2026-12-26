# Sistema de diseño

## Principios

El sistema visual usa CSS y componentes React existentes, sin añadir una librería pesada ni telemetría. La identidad es de finanzas locales: jerarquía clara, baja competencia visual, densidad moderada y cifras comparables sin depender solo del color.

## Tokens

Los tokens globales viven en `apps/web/src/styles.css`:

- Superficies: lienzo, panel, panel elevado, sidebar y controles.
- Bordes: sutil, normal y fuerte.
- Texto: primario, secundario y terciario.
- Marca y foco: acento y contorno de teclado visible.
- Estados semánticos: positivo, negativo y advertencia con superficies relacionadas.
- Espaciado en múltiplos de 4 px, radios compartidos, sombra de panel y duración de movimiento.

Los componentes nuevos deben usar estos tokens y evitar valores hexadecimales repetidos o medidas arbitrarias.

## Estados y accesibilidad

Los controles deben tener reposo, hover, foco, activo y desactivado; los mensajes identifican espera, éxito, aviso y error. El estado no se comunica solo mediante color. Se respeta `prefers-reduced-motion`, y los campos/botones conservan foco de teclado. Los controles principales y destinos de navegación mantienen objetivos de al menos 44 × 44 CSS px; no se admiten excepciones compactas que reduzcan la zona pulsable de una acción. Los nombres de campo, importes, celdas y encabezados de tablas deben priorizar legibilidad: tamaño base de 12 px para etiquetas e importes tabulares y al menos 11 px para encabezados compactos.

## Tipografía, objetivos y confirmaciones

- **Escala mínima:** `--text-xs` (12 px) para etiquetas, importes y metadatos; `--text-2xs` (11 px) solo para insignias compactas y encabezados de tabla. Evita tamaños inferiores y conserva esta escala en móvil.
- **Objetivos:** `--target-size` (44 px) como altura mínima de `.button`, `.check-field` y controles de fila; no se admiten excepciones compactas.
- **Texto terciario:** `--text-tertiary` se define por tema en `styles.css` (oscuro `#91a4bb`, claro `#586d83`). Debe mantener al menos 4,5:1 de contraste sobre la superficie correspondiente para texto normal.
- **Tablas:** las tablas de datos deben llevar `<caption class="sr-only">`, `th scope="col"` (o `row`) y, si desbordan, un contenedor `role="region"` con nombre y `tabIndex=0`.
- **Confirmaciones:** no se usa `window.confirm`. `useConfirm()` (`ConfirmDialog.tsx`) abre un `<dialog role="alertdialog">` modal con título y consecuencia, foco inicial en «Cancelar», Esc y clic en el fondo para cancelar, y retorno del foco al control de origen. El botón de confirmación nombra la acción («Eliminar objetivo») y usa `danger` si es destructiva o irreversible.
- **Controles compartidos:** `styles.css` define la base; `ui-refinement.css` e `interactions.css` completan el tema y los estados. Las reglas específicas de sección ajustan la disposición sin perder foco visible, contraste ni el objetivo táctil. Las animaciones no esenciales respetan `prefers-reduced-motion`.

## Reglas responsive

- Escritorio: navegación lateral y paneles en dos columnas cuando el espacio lo permite.
- Tablet: navegación horizontal, cuadrículas reducidas y filtros reorganizados.
- Móvil: prioridad a indicadores y acciones frecuentes, navegación horizontal contenida y tablas desplazables dentro de su región.
- No se oculta información financiera clave para ajustar el layout.

La referencia viva es la propia aplicación; las capturas no sustituyen componentes funcionales.

## Accesibilidad y diseño adaptable

- El primer elemento de la shell es un enlace visible al recibir foco para saltar la navegación; el destino principal es enfocable.
- Al navegar entre secciones, el foco pasa al título principal actualizado y el título se desplaza a la zona visible incluso cuando la navegación comienza tras recorrer una página larga. No debe usarse `preventScroll` sin un desplazamiento explícito posterior.
- Las regiones de tablas anchas tienen nombre accesible y pueden recibir foco para desplazamiento horizontal local; la tabla de proyección debe seguir esta misma regla. La página completa no debe desbordarse.
- Los controles de acción frecuentes usan un objetivo de 44 × 44 CSS px cuando corresponde. Los campos visibles deben tener una etiqueta programática; los placeholders no sustituyen a una etiqueta.
- El contraste de los textos financieros prioritarios debe alcanzar 4,5:1 para texto normal y 3:1 para texto grande sobre su fondo efectivo, en ambos temas.
- `prefers-reduced-motion: reduce` elimina animaciones, transiciones y desplazamientos espaciales no esenciales (incluido el desplazamiento vertical de botones activos), conservando el feedback no espacial y los cambios funcionales.
- Mantén utilizables las doce secciones en ambos temas, desde 320 CSS px hasta escritorio.


## Estados compartidos, formularios y datos accesibles (#204)

- `AsyncStates.tsx` proporciona `FeedbackMessage`, `LoadingState` y `EmptyState`. Los errores usan `role="alert"`; los éxitos y estados no urgentes usan `role="status"`; la carga se anuncia de forma breve y no duplica regiones live. El mensaje conserva los colores del tema y el indicador queda estático cuando se solicita movimiento reducido. Los mensajes informativos usan un tono neutro; el éxito, el aviso y el error tienen tonos semánticos diferenciados y legibles en ambos temas.
- Los estados vacíos conservan título y explicación, y pueden incluir una acción contextual. Los errores de carga mantienen una acción de reintento cuando existe.
- Los formularios con grupos funcionales usan `fieldset` y `legend`; cada control mantiene su etiqueta y descripción propia. La agrupación semántica no sustituye a la validación del campo.
- La distribución de gastos por categoría conserva su representación visual y añade una tabla desplegable con categoría, importe exacto en la divisa del resumen y número de movimientos. La tendencia mensual conserva una tabla con título accesible, columnas etiquetadas, cifras exactas de ingresos, gastos y ahorro y barras con contraste mínimo de 3:1 sobre su pista en ambos temas. El mes funciona como encabezado de fila y permanece visible al desplazar la tabla; las gráficas abren el detalle de importes. La proyección reutiliza su región de tabla desplazable.
- La simulación presupuestaria usa métricas sin tarjetas anidadas; se conservan valores base, horizonte, supuestos, advertencias y tabla mensual.
- `ConfirmDialog` es el patrón de confirmación modal. El registro, el traspaso y la importación requieren su propia previsualización y una acción explícita de confirmación.
- La conformidad de accesibilidad requiere además revisión humana con tecnología asistiva y zoom; la documentación de diseño no equivale a una certificación.

## Identidad compartida y Resumen editorial

La navegación, las acciones principales y el lienzo comparten una paleta marfil, petróleo y menta; las superficies de cada sección conservan sus estados semánticos y contrastes. `ui-refinement.css` mantiene esta capa común separada de las reglas del dominio. La navegación agrupa las doce rutas en Mi dinero, Planificar, Analizar y Herramientas tanto en escritorio como en el menú ampliado de móvil. `InterfaceIcon` acompaña las etiquetas visibles con iconos lineales y decorativos (`aria-hidden`); el texto sigue siendo el nombre accesible. La ruta activa se distingue por peso y contraste, con `aria-current` para lectores de pantalla. El estado de la conexión se muestra en la cabecera. La lista compacta conserva el mismo orden y los mismos enlaces para evitar pérdida de foco al cambiar de tamaño. En pantallas de hasta 700 px, `MobileDock` ofrece accesos rápidos a Inicio, Registro, Planificar y Asistente cuando la cabecera queda fuera de vista; Más abre el menú completo existente. La barra inferior deja espacio para el área segura y se oculta al editar campos de texto o abrir un diálogo.

El Resumen refuerza el importe registrado con un contraste alto y distingue ahorro positivo de diferencia negativa; no colorea una cifra no disponible como éxito. La cifra principal se refiere al periodo seleccionado; la agenda de próximos cargos e ingresos conserva su propio horizonte. La barra de gasto y ahorro solo aparece cuando los importes permiten representar un reparto completo de ingresos. El bloque de atención muestra hasta tres señales pendientes y distingue una falta de cobertura de un análisis sin señales. Cada señal prioriza el título y la acción, y conserva periodo, ámbito y criterio en su evidencia. El acceso a Revisión financiera prepara el mismo mes cuando el intervalo pertenece a un solo mes ya iniciado, sin generar la revisión al abrirlo.

## Movimientos y flujo de caja

El historial es la referencia de Movimientos. La búsqueda y los filtros se distinguen de las acciones de registro, traspaso e importación; el ámbito global de cuentas se identifica por separado y tiene acceso desde la propia sección. Los importes se alinean en una columna; las unidades menores sin divisa nativa se mantienen visibles y su explicación se separa tipográficamente del importe sin atribuirles ninguna moneda. En pantallas estrechas se desplaza la tabla dentro de su región, no toda la página.

Planificación abre con el flujo de caja y agrupa el resto de herramientas por propósito: revisar gastos y ahorrar, organizar deudas y explorar más ingresos. Los accesos permiten llegar directamente al diagnóstico presupuestario y a las herramientas existentes. Los avisos de consulta de sugerencias aparecen junto a sus resultados; un fallo no se presenta como un conjunto vacío. El saldo mínimo, la reserva y sus avisos se leen junto al resultado. Los escenarios se identifican como simulaciones que no guardan movimientos; el detalle y la procedencia siguen disponibles.

## Presupuestos

El balance del mes separa lo asignado, lo gastado y lo que queda por asignar. La tabla prioriza el disponible por categoría, permite buscar o mostrar solo saldos negativos y explica que el disponible de Actual puede incluir arrastres. La edición identifica categoría y periodo antes de guardar en Actual; un error conserva el borrador. La ayuda de las alertas distingue añadir una regla al formulario de guardarla en la aplicación.

## Cuentas

El listado abre con los saldos actuales y el acceso a los movimientos de cada cuenta. El filtro cambia qué cuentas se ven, no cuáles entran en el análisis. Si no hay conversión, el saldo conserva su moneda y explica por qué no se presenta un equivalente. La procedencia y la aportación al patrimonio se pueden consultar en cada fila; el patrimonio neto se muestra por separado y solo con datos suficientes.

## Informes

La comparativa identifica los dos periodos, el ámbito de cuentas y la divisa antes de mostrar los importes. La variación no se muestra si falta una base comparable. La comparación y el gasto por categoría preceden a la exportación; las consultas opcionales de IPC e IPCA histórico quedan después. Antes de descargar, la previsualización confirma qué se incluye y distingue el informe agregado del anexo opcional de PDF y Excel. Al cancelar, el foco vuelve al botón que abre la previsualización.

## Patrimonio y documentos

El resumen distingue patrimonio, liquidez y valoraciones fechadas. Las magnitudes de Actual, activos y pasivos se representan en una escala común con cero explícito solo con cobertura completa; los pasivos se restan. Los elementos y justificantes archivados se muestran con filtros independientes. La valoración se redacta dentro de su propio elemento; un fallo al consultar el inventario no oculta los justificantes que sí se han cargado. La exportación distingue metadatos de archivos: incluir el contenido de los justificantes es una decisión explícita que se vuelve a pedir si se desmarca el conjunto.

## Inteligencia financiera

Los filtros identifican periodo, cuentas y divisa antes de los resultados. El resumen de prioridades corresponde únicamente a los hallazgos de la página visible y permite saltar al primero de cada prioridad, sin presentar ese recuento como total global. Cada hallazgo distingue la prioridad de su grado de certeza y conserva la regla, la fuente y las limitaciones en el propio detalle. Cambiar el estado de revisión o clasificar un comercio no modifica movimientos ni presupuestos en Actual. Los ajustes de detección y la explicación de los criterios se abren cuando hacen falta; la revisión no depende de la IA local.

## Revisión financiera

La fecha de referencia elige una semana o un mes, no programa tareas. El periodo, el corte, las cuentas y la divisa preceden los puntos de revisión. El progreso cuenta exclusivamente puntos revisados; los aplazados y pendientes quedan separados. El acceso al primer pendiente lleva el foco a su título y no cambia su estado. Las decisiones y sus efectos se explican junto a los controles; el resumen y el historial quedan separados de los puntos que requieren atención. Un fallo al generar una revisión no borra el resultado anterior. El historial distingue metadatos de datos financieros y explica cuándo se conservan las decisiones al regenerar.

## Objetivos

El listado y el filtro de estado preceden al formulario. Las dos barras se distinguen por etiqueta y tratamiento visual: ahorro inicial registrado y progreso estimado para la fecha objetivo. El saldo futuro no se presenta como dinero ya ahorrado. Editar abre el formulario correspondiente y sitúa el foco en el primer campo, salvo que lo hayas llevado entretanto a otra acción. Volver al mismo formulario conserva el borrador; para abrir otro objetivo o uno nuevo con cambios sin guardar, se pide confirmación. El cálculo de otro escenario no modifica la meta guardada. Lista y calendario comparten origen y divisa por elemento; la agenda no mezcla datos de distintos meses y el calendario se desplaza dentro de su región en pantallas estrechas.

## Asistente

El acceso «Hacer una pregunta» aparece inmediatamente después de la comparación de gastos para no desplazar los controles de la primera tarea en móvil; lleva al formulario existente sin seleccionar automáticamente un proveedor ni enviar una consulta. La consulta financiera local, la pregunta pública, el plan público con ejecución local y la investigación web distinguen sus borradores y permisos. Con un modelo externo configurado, «Compartir mis datos» permite elegir y revisar en local información personal o campos concretos del presupuesto antes de autorizar un único envío. La previsualización identifica el destino, el modelo y el contenido exacto; cambiar la selección o el destino requiere una nueva autorización. Consulta [Privacidad y flujo de datos](privacy.md#compartir-mis-datos) para conocer los límites de esta modalidad. La respuesta del modelo se distingue de los importes, el periodo y las cuentas calculados por la aplicación. La búsqueda pública mantiene a la vista las fuentes y sus limitaciones documentales.

## Ajustes

Los enlaces de sección llevan a interfaz, presupuesto, cuentas del análisis, divisa, servicios, privacidad y recuperación. Los controles de cuenta y divisa aparecen antes del diagnóstico, igual que en los enlaces de sección. Los cambios de interfaz y divisa se editan en un borrador hasta guardar; al descartarlos no se envía ninguna solicitud. Las tasas se identifican por divisas, fecha y fuente. El diagnóstico queda visible después de las preferencias principales, diferencia configuración de disponibilidad y no ejecuta consultas externas. Una respuesta local que no se puede verificar no indica disponibilidad; si falta seleccionar el presupuesto activo, se indica sin confundirlo con una conexión comprobada. Las copias restaurables y el restablecimiento de preferencias se presentan por separado; restablecer requiere confirmación y no elimina los movimientos.

### Comparación de importes

Las cuentas se distribuyen en una cuadrícula adaptable de saldos, sin ocultar moneda, ámbito ni procedencia. En Presupuestos, «Por asignar» se prioriza y el consumo de lo asignado solo se representa con importes conocidos y una asignación positiva. En Informes, las barras de cada fila comparten escala y origen en cero; no se muestran si la comparación no es válida. Los valores exactos y los avisos permanecen visibles.
