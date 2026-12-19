# Fuentes estadísticas oficiales: Economic Data Gateway

La pasarela de [#233](https://github.com/miguel-np/personal-budget/issues/233) ofrece un catálogo cerrado de series de INE. No habilita consultas para MCP ni para modelos. **Informes** incorpora una comparación opcional de [#232](https://github.com/miguel-np/personal-budget/issues/232): vincula expresamente una categoría de gasto a «Alimentos y bebidas no alcohólicas», «Electricidad de la vivienda principal», «Gas natural de la vivienda principal» o «Suministro de agua de red». Permite comparar el mismo mes de dos años consecutivos o dos periodos completos de doce meses. No asigna categorías automáticamente. La confirmación vale para una sola solicitud y la consulta externa no se realiza si falta gasto local comparable.

Al INE solo se solicita la serie pública, siempre con la misma ventana fija; no salen la categoría, el periodo elegido, el ámbito ni los importes. La comparación usa gasto neto registrado en euros, descuenta devoluciones, excluye traspasos y no toma un mes sin datos como gasto cero. Requiere importes netos positivos y todos los niveles necesarios del índice de la misma base, sin usar datos de caché obsoletos. La variación ajustada se calcula dividiendo la razón de gasto por la razón de índices. No representa cantidades compradas, inflación personal ni una causa identificada.

## Catálogo

| Clave local | INE Tempus3 | Territorio / grupo | Tabla INE |
| --- | --- | --- | --- |
| `ine-cpi-general` | `IPC290751` | Nacional, índice general | [76125](https://www.ine.es/jaxiT3/Tabla.htm?t=76125) |
| `ine-cpi-food` | `IPC290755` | Nacional, alimentos y bebidas no alcohólicas, ECOICOP v2 grupo 01 | [76125](https://www.ine.es/jaxiT3/Tabla.htm?t=76125) |
| `ine-cpi-electricity` | `IPC291023` | Nacional, electricidad, ECOICOP v2 clase 0451 | [76127](https://www.ine.es/jaxiT3/Tabla.htm?t=76127) |
| `ine-cpi-natural-gas` | `IPC291843` | Nacional, gas natural, ECOICOP v2 subclase 04521 | [79184](https://www.ine.es/jaxiT3/Tabla.htm?t=79184) |
| `ine-cpi-water-supply` | `IPC291827` | Nacional, suministro de agua de red, ECOICOP v2 subclase 04411 | [79184](https://www.ine.es/jaxiT3/Tabla.htm?t=79184) |

Las series del catálogo son niveles del IPC mensual nacional, base 2025, unidad Tempus3 133 y escala 1. Para electricidad, la clase 0451 contiene solo la [subclase 04510](https://www.ine.es/metodologia/t25/contenido_subclases_base_2025.pdf#page=11): electricidad de la vivienda principal, incluidos gastos de contrato y contador. No corresponde a una factura conjunta de luz y gas, agua, otros servicios ni otras viviendas. El índice nacional no refleja tu tarifa, consumo ni cambios de contrato.

La [subclase 04521](https://www.ine.es/metodologia/t25/contenido_subclases_base_2025.pdf#page=11) corresponde al gas natural de la vivienda principal, incluidos gastos de contrato y contador. Selecciona solo gasto de gas natural que puedas separar de otros suministros. No uses bombonas de butano o propano, gasóleo, electricidad ni facturas mixtas. El índice no calcula el precio o consumo de tu factura.

La [subclase 04411](https://www.ine.es/metodologia/t25/contenido_subclases_base_2025.pdf#page=17) cubre el suministro de agua fría por red, incluido el contrato y el contador. Usa una categoría separada: no incluye saneamiento, alcantarillado, agua embotellada ni otros servicios. No compares un recibo conjunto si esos cargos no están separados. El índice es nacional: no mide tu tarifa municipal, tu consumo ni el importe de tu recibo.

Se usa `DATOS_SERIE` con `nult=36` según la [referencia oficial](https://www.ine.es/dyngs/DAB/es/index.htm?cid=1100). El periodo deriva de `Anyo` y `FK_Periodo`, no del timestamp ni de la fecha de descarga. Se usa el nivel mensual de la base vigente, no el código de una base anterior ni la tasa anual.

La comparación ampliada toma el mes cerrado elegido como fin del periodo reciente y usa dos ventanas contiguas de doce meses. Exige los 24 niveles mensuales positivos de la misma serie y base, y usa la media aritmética de los doce niveles de cada ventana. Es una comparación de periodos móviles, no la tasa interanual de su último mes. En cada mes debe constar algún movimiento no transferido en el ámbito de cuentas. Un mes con actividad pero sin gasto en la categoría no añade importe; un mes sin actividad registrada impide el cálculo y no se imputa como cero. Esta comprobación no garantiza la completitud del historial.

El organismo, tabla, serie, dimensiones, [metodología](https://www.ine.es/metodologia/t25/metodologia_IPC_base_2025.pdf) y [condiciones de reutilización](https://www.ine.es/aviso_legal/) viajan como procedencia. Citar al INE, la fecha de actualización cuando conste y el enlace original, sin alterar el sentido ni sugerir patrocinio. El contrato de datos de serie no informa la publicación individual ni el estado de revisión: quedan desconocidos. Un dato ausente o secreto queda sin valor, nunca como cero. Para revisar una comparación, distinguir también la fecha de publicación de los resultados del calendario oficial, que este adaptador no consulta.

### Verificar la procedencia de la comparación de IPC

La ruta comprueba el descriptor completo del catálogo, el enlace de descarga y la ventana de 36 observaciones antes de calcular o sugerir un mes. Una discrepancia devuelve «Sin comparación». En «Fuente y método» se pueden revisar la clasificación, el código y el enlace reproducible. Abrir ese enlace contacta con el INE desde el navegador.

## Resiliencia y límites

- Una instancia por backend. La caché en memoria tiene como máximo una entrada por serie/filtros fijos del catálogo; no se incluye en el backup y se reconstruye al reiniciar. Vigencia de consulta de 24 h para IPC mensual; conserva descarga y última revalidación por separado. Aprovecha ETag o Last-Modified si la fuente los facilita. Si falla la renovación, la copia tiene aviso y edad de revalidación; se descarta después de 31 días. Una descarga reciente no garantiza que la consulta ya incluya el último mes cerrado. Si falta un nivel necesario, el comparador no calcula. Si la misma ventana oficial verificada cubre íntegramente una comparación anterior, propone su último mes cerrado. Elegirlo no consulta al INE ni reutiliza el consentimiento: al autorizar otra comparación se vuelve a comprobar el historial local. No se sugiere un mes si la fuente no se pudo consultar o la copia quedó obsoleta.
- Una petición en vuelo, hasta seis intentos HTTP por minuto, 4 s por mensaje HTTP y 64 KiB por cuerpo JSON. Límite propio, no una cuota que garantice el INE. Se reintenta una sola vez con espera aleatoria para fallos de red, 429 y 5xx. Si Retry-After supera un segundo se devuelve el resultado degradado sin esperar y se suspende la fuente durante el plazo indicado. Tres consultas fallidas por transporte abren el circuito al menos un minuto. No se reintentan errores de esquema o de respuesta definitiva.
- La única solicitud es GET HTTPS al host oficial fijo, sin credenciales ni redirecciones. No acepta una URL ni campos financieros desde el llamante. Los metadatos de texto remotos no se aprovechan como instrucciones ni se devuelven al modelo. No se registran cuerpos, importes, identificadores privados ni secretos.

Al añadir un proveedor, validar códigos y metadatos con documentación oficial; crear un adaptador tipado con catálogo cerrado, definir límites, frescura y licencia, y mantener separados los presupuestos de peticiones por organismo. No aceptar URLs arbitrarias ni reutilizar el servicio de búsqueda documental.

## Eurostat · catálogo histórico v1 (#237)

En Informes se puede autorizar una consulta puntual de dos o tres series de España, Francia y Portugal. El backend usa una instancia separada de la pasarela con el mismo límite de peticiones, caché de 24 horas y circuito propios. El endpoint local POST `/api/v1/reports/hicp` solo acepta confirmación, países distintos y un mes de 2023–2025. No accede a Actual. La selección de mes se resuelve en local sobre 36 meses fijos por país.

El candidato es el [archivo de Eurostat prc_hicp_manr](https://ec.europa.eu/eurostat/databrowser/product/page/prc_hicp_manr), frecuencia mensual M, tasa de variación anual RCH_A, agregado general CP00. El archivo termina en diciembre de 2025 y no muestra inflación actual; no se enlaza automáticamente con la serie sucesora. La tasa compara el índice con el mismo mes del año anterior. Ni el nivel de precios entre países ni el gasto de un hogar se deducen de esas tasas. Véanse la [metodología](https://ec.europa.eu/eurostat/cache/metadata/en/prc_hicp_esms.htm) y las [condiciones de reutilización](https://ec.europa.eu/eurostat/about-us/policies/copyright).

La lectura JSON-stat comprueba dimensiones y posiciones. Se admiten tasas negativas, cero y marcas p o r. Las demás marcas, incluidos cortes de serie, impiden utilizar la celda. La descarga no equivale a la publicación. No se sustituye el mes solicitado por el último observado ni se comparan copias sin revalidar. Un fallo de consulta no demuestra que falte el dato para ese mes.

Validación pendiente antes de publicar la función: contrastar el identificador histórico, los filtros, el esquema y los indicadores de revisión con respuestas reales de los tres países y verificar la disponibilidad del archivo y su calendario. Las pruebas sintéticas no certifican el servicio. Si el catálogo cambia se debe revisar una nueva versión antes de aceptar otros códigos.

Para contrastar el archivo de diciembre de 2025 con las tres series públicas, ejecutar `PERSONAL_BUDGET_RUN_HICP_ACCEPTANCE=1 npm test -- services/api/tests/hicp.test.ts`. Esta prueba optativa exige cobertura conjunta y conserva los límites de la pasarela. El botón «Dejar de esperar» descarta la respuesta local. Las consultas públicas que ya recibió el servidor pueden terminar.
