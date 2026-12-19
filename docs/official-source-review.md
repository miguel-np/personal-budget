# Evaluación de fuentes para presupuestos familiares

## Estado de la evidencia

Revisión de diseño para #234–#236 y #238. El entorno de trabajo denegó el acceso a los organismos nacionales consultados. Los enlaces son puntos de partida oficiales para reproducir la revisión. No se pudo registrar una fecha de consulta satisfactoria, licencias verificadas ni muestras oficiales. Las frecuencias y coberturas indicadas son hipótesis de selección que hay que confirmar por edición. Ningún candidato queda autorizado para producción por este documento.

## Cómo obtener un inventario acotado

Desde la raíz, con las dependencias del proyecto instaladas, ejecutar solo el tema que se vaya a revisar.

~~~sh
node --import tsx scripts/inspect-statistics.ts epf
node --import tsx scripts/inspect-statistics.ts electricity
node --import tsx scripts/inspect-statistics.ts gas
node --import tsx scripts/inspect-statistics.ts telecom
node --import tsx scripts/inspect-statistics.ts households
~~~

El script es independiente del producto. Lee metadatos públicos en JSON, sin credenciales, redirecciones, movimientos, categorías ni texto libre. Cada petición tiene un máximo de 4 segundos y 64 KiB. La búsqueda por tema no sigue enlaces de distribuciones ni consulta registros. Ante error termina con código distinto de cero. No interpretar un fallo como catálogo vacío.

- [INE Tempus](https://www.ine.es/dyngs/DAB/index.htm?cid=1100). La operación candidata EPF usa TABLAS_OPERACION. El resultado distingue el identificador de tabla de su código. La cantidad recibida no acredita que el listado esté completo: no se afirma un total ni si falta parte del catálogo. Confirmar operación, paginación e identificador en INEbase antes de utilizar una tabla.
- [CNMC Data](https://data.cnmc.es/api/endpoints). La consulta candidata CKAN usa package_search en el dominio del catálogo documentado por la CNMC, orden por nombre y hasta tres páginas de dos conjuntos. El informe indica si quedan resultados. La paginación del inventario no prueba la paginación de registros de DataStore. Es obligatorio comprobar antes la distribución activa y la [FAQ](https://data.cnmc.es/api/faq). Un límite desconocido no supone acceso ilimitado.
- Guardar dos ejecuciones y comparar por nombre de conjunto e identificador de recurso, no por posición. Si cambia un identificador, formato, licencia, unidad o población, suspender la correspondencia hasta revisar el reemplazo. La modificación de metadatos y la actualización de la distribución son fechas distintas. Ninguna garantiza el último periodo observado.

### Inspección opcional del esquema

Añade como segundo argumento el identificador de tabla EPF o el UUID de recurso CNMC obtenido en el primer paso. La herramienta repite la búsqueda y solo consulta un identificador incluido en esa respuesta. No se admiten URL de entrada.

Para EPF se consultan las variables declaradas por la tabla. Su presencia no demuestra que todos los cruces sean válidos. Para CNMC se requiere DataStore activo. Se solicitan como máximo dos páginas de dos filas ordenadas por identificador, sin seguir enlaces de distribución. Solo se devuelven campos, tipos, recuentos y metadatos del recurso. Los valores de las filas se descartan. Si cambian el esquema, identificador o total, hay filas repetidas o la respuesta supera el límite, se interrumpe la inspección. Una muestra vacía no demuestra cobertura.

Los contratos de VARIABLES_TABLA y datastore_search están probados con respuestas sintéticas. La comprobación de los endpoints y las revisiones en origen sigue pendiente.

| Candidato | Evidencia para aceptar | Motivo de abstención |
| --- | --- | --- |
| EPF, gasto medio por hogar y grupo | Tabla y serie, año completo, euros corrientes por hogar, ámbito, grupo y versión de clasificación, error muestral y fecha de publicación | Datos por persona, porcentaje, año parcial, clasificación distinta, categoría mixta o desglose no publicado conjuntamente |
| CNMC, electricidad y gas | Mercado, unidad, periodo, segmento doméstico, impuestos, cobertura y revisión | €/MWh mayorista solo aporta contexto. Una factura no determina el consumo |
| CNMC, telecomunicaciones y panel de hogares | Servicios incluidos, paquete, unidad por línea u hogar, periodo de encuesta y muestra | No equiparar líneas con hogares ni paquetes con servicios separados |
| [Banco de España](https://www.bde.es/webbe/es/estadisticas/recursos/api-estadisticas-bde.html), Euríbor a doce meses y tipos oficiales | Validar en el catálogo JSON el código de cada serie, definición, plazo, frecuencia, porcentaje anual, fecha de observación y publicación, revisiones y calendario | Un tipo diario no sustituye a la media mensual. La cuota incluye componentes distintos del interés. Sin contrato completo no procede simular cuotas |

Antes de activar cada serie hay que registrar la URL de metadatos y metodología, la edición, licencia y atribución exigida, el último periodo, fechas de publicación y descarga, el desfase observado y una muestra mínima redistribuible. Repetir con una revisión y con un periodo ausente. No reutilizar la caché entre organismos.

## Investigación territorial de #238

El siguiente orden prioriza la posibilidad de establecer una comparación válida y después el coste de mantenimiento. Las decisiones son provisionales. No hay integración de producto, scraping ni creación de nuevas issues.

| Orden y fuente candidata | Canal a contrastar y unidad | Utilidad, riesgos y decisión |
| --- | --- | --- |
| 1. [INE, Índice de Precios de Vivienda en Alquiler](https://www.ine.es/) | INEbase, comprobar tabla en API oficial Tempus. Índice anual de evolución por territorio, contrastar población de contratos y base | Observar. Sirve para contextualizar cambios anuales de alquiler. No mide renta mensual en euros ni precio de oferta. Coste medio por cambios de base |
| 2. [MIVAU, Sistema Estatal de Referencia del Precio del Alquiler de Vivienda](https://serpavi.mivau.gob.es/) | Portal oficial y posibles ficheros estadísticos agregados. Revisar edición anual, zona, superficies, población de viviendas y medida publicada en €/mes o €/m² | Observar solo agregados. Descartar búsquedas de inmueble que requieran dirección o referencia catastral. Coste alto por cambios de edición y supresión en zonas pequeñas |
| 3. [AEAT, estadística de declarantes del IRPF por municipios](https://sede.agenciatributaria.gob.es/Sede/datosabiertos.html) | Tablas y descargas por ejercicio fiscal, municipio y tramo. Comprobar umbrales de publicación, territorio común y exclusiones forales | Observar como contexto fiscal. Distinguir declaración individual o conjunta, titular, media y mediana. No equivale al sueldo ni a la renta disponible del hogar. Coste medio por cambios fiscales |
| 4. [SEPE, paro registrado y contratos por municipios](https://www.sepe.es/HomeSepe/que-es-el-sepe/estadisticas.html) | Portal estadístico y ficheros mensuales. Separar personas registradas al cierre, contratos durante el mes y beneficiarios de prestaciones | Observar solo para contexto laboral. Una persona puede firmar varios contratos. La EPA es una encuesta con otra población y calendario. Coste medio por cambios de ficheros |
| 5. [Seguridad Social, afiliación por municipios](https://www.seg-social.es/) | Portal de estadísticas y ficheros mensuales. Verificar régimen, localización de la cuenta de cotización, media mensual o último día y pluriactividad | Observar. Afiliaciones y personas ocupadas no son equivalentes. No restar del paro registrado ni inferir riesgo individual. Coste medio |
| 6. [Catastro, valor de referencia](https://www.sedecatastro.gob.es/) | Sede y mapas de valores por ejercicio. Distinguir cartografía agregada de consulta individual con identificación | Descartar la consulta individual. El valor fiscal no es una tasación ni el precio de alquiler. Coste alto y exposición innecesaria de ubicación |

El IPVA y las estadísticas de MIVAU pueden compartir fuentes administrativas. No se deben sumar ni tratar como dos confirmaciones independientes. Comparar primero cobertura, periodo, actualización de contratos y denominador. SEPE y Seguridad Social miden fenómenos distintos. Una caída de afiliaciones no implica el alta de esas personas como paradas.

Para cada fila siguen sin verificar la URL de distribución o endpoint, esquema y estabilidad de identificadores, autenticación, paginación, cuotas, primer y último periodo, retraso real, revisiones y condiciones de atribución y redistribución. No se presume API por la existencia de un portal, ni se ha confirmado un MCP oficial. Un MCP comunitario no acredita licencia ni metodología. Hasta verificar esas condiciones no se propone redistribuir datos. La selección de territorio debe ser explícita y las comparaciones privadas se calculan localmente.
