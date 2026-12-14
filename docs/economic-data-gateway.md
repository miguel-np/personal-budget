# Fuentes estadísticas oficiales: Economic Data Gateway

La integración interna de [#233](https://github.com/miguel-np/personal-budget/issues/233) ofrece un catálogo cerrado para el futuro comparador IPC de [#232](https://github.com/miguel-np/personal-budget/issues/232). No añade superficie HTTP, UI, MCP ni acceso a redes para Ollama. El servicio está desactivado salvo que el futuro consumidor lo habilite explícitamente al crearlo (`new EconomicDataGateway({ enabled: true })`). La configuración del usuario y el cálculo de variación real pertenecen a #232. Un fallo devuelve un estado degradado, no una excepción esperada ni un cero que pueda contaminar una comparación.

## Catálogo

| Clave local | INE Tempus3 | Territorio / grupo |
| --- | --- | --- |
| `ine-cpi-general` | `IPC290751` | Nacional, índice general |
| `ine-cpi-food` | `IPC290755` | Nacional, alimentos y bebidas no alcohólicas, ECOICOP v2 grupo 01 |

[Tabla 76125](https://www.ine.es/jaxiT3/Tabla.htm?t=76125), IPC nacional, nivel de índice mensual, base 2025, unidad Tempus3 133 y escala 1. Se usa `DATOS_SERIE` con `nult=36` según la [referencia oficial](https://www.ine.es/dyngs/DAB/es/index.htm?cid=1100). El periodo deriva de `Anyo` y `FK_Periodo`, no del timestamp ni de la fecha de descarga. Se usa el nivel mensual de la base vigente, no el código de una base anterior ni la tasa anual.

El organismo, tabla, serie, dimensiones, [metodología](https://www.ine.es/metodologia/t25/metodologia_IPC_base_2025.pdf) y [condiciones de reutilización](https://www.ine.es/aviso_legal/) viajan como procedencia. Citar al INE, la fecha de actualización cuando conste y el enlace original, sin alterar el sentido ni sugerir patrocinio. El contrato de datos de serie no informa la publicación individual ni el estado de revisión: quedan desconocidos. Un dato ausente o secreto queda sin valor, nunca como cero. Para revisar una comparación, distinguir también la fecha de publicación de los resultados del calendario oficial, que este adaptador no consulta.

## Resiliencia y límites

- Una instancia por backend. La caché en memoria tiene como máximo una entrada por serie/filtros fijos, dos hoy; no se incluye en el backup y se reconstruye al reiniciar. Vigencia de consulta de 24 h para IPC mensual; conserva descarga y última revalidación por separado. Aprovecha ETag o Last-Modified si la fuente los facilita. Si falla la renovación, la copia tiene aviso y edad de revalidación; se descarta después de 31 días. Una descarga reciente no afirma que el INE ya haya publicado el mes en curso.
- Una petición en vuelo, hasta seis intentos HTTP por minuto, 4 s por mensaje HTTP y 64 KiB por cuerpo JSON. Límite propio, no una cuota que garantice el INE. Se reintenta una sola vez con espera aleatoria para fallos de red, 429 y 5xx. Si Retry-After supera un segundo se devuelve el resultado degradado sin esperar y se suspende la fuente durante el plazo indicado. Tres consultas fallidas por transporte abren el circuito al menos un minuto. No se reintentan errores de esquema o de respuesta definitiva.
- La única solicitud es GET HTTPS al host oficial fijo, sin credenciales ni redirecciones. No acepta una URL ni campos financieros desde el llamante. Los metadatos de texto remotos no se aprovechan como instrucciones ni se devuelven al modelo. No se registran cuerpos, importes, identificadores privados ni secretos.

Al añadir un proveedor, validar códigos y metadatos con documentación oficial; crear un adaptador tipado con catálogo cerrado, definir límites, frescura y licencia, y mantener separados los presupuestos de peticiones por organismo. No aceptar URLs arbitrarias ni reutilizar el servicio de búsqueda documental.
