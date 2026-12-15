# Fuentes estadísticas oficiales: Economic Data Gateway

La pasarela de [#233](https://github.com/miguel-np/personal-budget/issues/233) ofrece un catálogo cerrado de series de INE. No habilita consultas para MCP ni para modelos. **Informes** incorpora una comparación opcional de [#232](https://github.com/miguel-np/personal-budget/issues/232): vincula expresamente una categoría de gasto a «Alimentos y bebidas no alcohólicas» o a «Electricidad de la vivienda principal». Permite comparar el mismo mes de dos años consecutivos o dos periodos completos de doce meses. No asigna categorías automáticamente. La confirmación vale para una sola solicitud y la consulta externa no se realiza si falta gasto local comparable.

Al INE solo se solicita la serie pública, siempre con la misma ventana fija; no salen la categoría, el periodo elegido, el ámbito ni los importes. La comparación usa gasto neto registrado en euros, descuenta devoluciones, excluye traspasos y no toma un mes sin datos como gasto cero. Requiere importes netos positivos y todos los niveles necesarios del índice de la misma base, sin usar datos de caché obsoletos. La variación ajustada se calcula dividiendo la razón de gasto por la razón de índices. No representa cantidades compradas, inflación personal ni una causa identificada.

## Catálogo

| Clave local | INE Tempus3 | Territorio / grupo | Tabla INE |
| --- | --- | --- | --- |
| `ine-cpi-general` | `IPC290751` | Nacional, índice general | [76125](https://www.ine.es/jaxiT3/Tabla.htm?t=76125) |
| `ine-cpi-food` | `IPC290755` | Nacional, alimentos y bebidas no alcohólicas, ECOICOP v2 grupo 01 | [76125](https://www.ine.es/jaxiT3/Tabla.htm?t=76125) |
| `ine-cpi-electricity` | `IPC291023` | Nacional, electricidad, ECOICOP v2 clase 0451 | [76127](https://www.ine.es/jaxiT3/Tabla.htm?t=76127) |

Las tres series son niveles del IPC mensual nacional, base 2025, unidad Tempus3 133 y escala 1. Para electricidad, la clase 0451 contiene solo la [subclase 04510](https://www.ine.es/metodologia/t25/contenido_subclases_base_2025.pdf#page=11): electricidad de la vivienda principal, incluidos gastos de contrato y contador. No corresponde a una factura conjunta de luz y gas, agua, otros servicios ni otras viviendas. El índice nacional no refleja tu tarifa, consumo ni cambios de contrato.

Se usa `DATOS_SERIE` con `nult=36` según la [referencia oficial](https://www.ine.es/dyngs/DAB/es/index.htm?cid=1100). El periodo deriva de `Anyo` y `FK_Periodo`, no del timestamp ni de la fecha de descarga. Se usa el nivel mensual de la base vigente, no el código de una base anterior ni la tasa anual.

La comparación ampliada toma el mes cerrado elegido como fin del periodo reciente y usa dos ventanas contiguas de doce meses. Exige los 24 niveles mensuales positivos de la misma serie y base, y usa la media aritmética de los doce niveles de cada ventana. Es una comparación de periodos móviles, no la tasa interanual de su último mes. En cada mes debe constar algún movimiento no transferido en el ámbito de cuentas. Un mes con actividad pero sin gasto en la categoría no añade importe; un mes sin actividad registrada impide el cálculo y no se imputa como cero. Esta comprobación no garantiza la completitud del historial.

El organismo, tabla, serie, dimensiones, [metodología](https://www.ine.es/metodologia/t25/metodologia_IPC_base_2025.pdf) y [condiciones de reutilización](https://www.ine.es/aviso_legal/) viajan como procedencia. Citar al INE, la fecha de actualización cuando conste y el enlace original, sin alterar el sentido ni sugerir patrocinio. El contrato de datos de serie no informa la publicación individual ni el estado de revisión: quedan desconocidos. Un dato ausente o secreto queda sin valor, nunca como cero. Para revisar una comparación, distinguir también la fecha de publicación de los resultados del calendario oficial, que este adaptador no consulta.

## Resiliencia y límites

- Una instancia por backend. La caché en memoria tiene como máximo una entrada por serie/filtros fijos, tres hoy; no se incluye en el backup y se reconstruye al reiniciar. Vigencia de consulta de 24 h para IPC mensual; conserva descarga y última revalidación por separado. Aprovecha ETag o Last-Modified si la fuente los facilita. Si falla la renovación, la copia tiene aviso y edad de revalidación; se descarta después de 31 días. Una descarga reciente no garantiza que la consulta ya incluya el último mes cerrado. Si falta un mes necesario, el comparador no calcula y permite elegir otro mes.
- Una petición en vuelo, hasta seis intentos HTTP por minuto, 4 s por mensaje HTTP y 64 KiB por cuerpo JSON. Límite propio, no una cuota que garantice el INE. Se reintenta una sola vez con espera aleatoria para fallos de red, 429 y 5xx. Si Retry-After supera un segundo se devuelve el resultado degradado sin esperar y se suspende la fuente durante el plazo indicado. Tres consultas fallidas por transporte abren el circuito al menos un minuto. No se reintentan errores de esquema o de respuesta definitiva.
- La única solicitud es GET HTTPS al host oficial fijo, sin credenciales ni redirecciones. No acepta una URL ni campos financieros desde el llamante. Los metadatos de texto remotos no se aprovechan como instrucciones ni se devuelven al modelo. No se registran cuerpos, importes, identificadores privados ni secretos.

Al añadir un proveedor, validar códigos y metadatos con documentación oficial; crear un adaptador tipado con catálogo cerrado, definir límites, frescura y licencia, y mantener separados los presupuestos de peticiones por organismo. No aceptar URLs arbitrarias ni reutilizar el servicio de búsqueda documental.
