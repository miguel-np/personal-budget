# Importación local de OFX y QFX compatible

La importación OFX y QFX compatible de **personal-budget** es una función local de lectura y conciliación. No inicia sesiones bancarias ni solicita credenciales. En la selección manual, el navegador lee el archivo y únicamente envía registros normalizados a la API local cuando se solicita una previsualización o una confirmación; no envía el fichero original.

## Perfiles admitidos

| Perfil | Tratamiento |
|---|---|
| OFX SGML 1.02 (OFXHEADER:100, DATA:OFXSGML, VERSION:102) | Admitido |
| OFX SGML 1.03 (OFXHEADER:100, DATA:OFXSGML, VERSION:103) | Admitido |
| OFX XML 2.x con raíz OFX y declaración XML opcional | Admitido si es UTF-8/ASCII válido y no contiene construcciones XML peligrosas o no admitidas |
| SGML con otras versiones/cabeceras | Rechazado |
| QFX compatible con OFX SGML 1.02/1.03 o XML sin extensiones | Solo un extracto bancario o de tarjeta con cuenta de origen identificada y CURDEF reconocido; no se admite cualquier QFX |
| QFX con etiquetas propietarias (incluidas INTU), inversiones, pendientes, correcciones, varias cuentas/estados de cuenta o divisas por movimiento | Rechazado |
| QIF y CAMT | No admitidos por este flujo |
| UTF-16/UTF-32, codificaciones desconocidas, DTD, entidades personalizadas y CDATA | Rechazados; no se intenta una conversión implícita |

Para SGML se respetan CHARSET:1252/WINDOWS-1252 cuando se declara expresamente, o UTF-8/ASCII. El contenido financiero no se repara silenciosamente cuando la codificación es incompatible.

El QFX compatible debe usar estructuras simples con etiquetas OFX reconocidas en mayúsculas, sin atributos, espacios de nombres, comentarios ni extensiones. Los grupos deben cerrarse explícitamente; en SGML se admite el cierre implícito de campos de texto conocidos. En XML la declaración XML es opcional, con UTF-8/ASCII, y los campos deben cerrarse. La cabecera ASCII completa y el inicio de la raíz deben estar dentro de los primeros 4.096 bytes; así se verifica la codificación declarada sin adivinarla. Si el perfil no es compatible, exporta OFX o CSV desde el banco. Cambiar la extensión no convierte el archivo.

## Límites y reglas de normalización

- Máximo de 350.000 bytes por fichero y 2.000 operaciones STMTTRN.
- Las fechas parten de DTPOSTED y se convierten a fecha civil YYYY-MM-DD; no se aplican desplazamientos de zona horaria.
- TRNAMT debe usar signo y punto decimal, con cero, uno o dos decimales, y convertirse de forma segura a unidades monetarias menores. Se rechazan importes cero, formato ambiguo, precisión adicional y valores fuera de rango.
- FITID es obligatorio para importar. El identificador estable personal-budget-ofx: se deriva de un hash de la identidad disponible de la cuenta de origen y FITID; el valor bancario sin procesar no se copia al identificador. OFX y QFX compatibles usan el mismo identificador si conservan la misma identidad de origen y FITID; cambiar de formato no garantiza que el banco conserve esos datos.
- NAME/MEMO se conservan en los campos de concepto disponibles. Los metadatos de cheque y referencia se anotan sin crear categorías nuevas.
- Registros con fecha, importe, FITID, concepto o campos obligatorios inválidos se aíslan y se muestran como rechazados. La interfaz exige una confirmación expresa para continuar solo con los registros válidos; no se importan los rechazados.
- Los campos singleton de un registro (DTPOSTED, TRNAMT, FITID, NAME, MEMO, CHECKNUM y REFNUM) no pueden repetirse. Una repetición ambigua se rechaza para esa operación; una declaración CURDEF repetida o varias cuentas de origen hacen que se rechace el extracto.
- Si un mismo FITID aparece varias veces con datos idénticos, se omiten las copias internas y se informa del número omitido; si se repite con datos distintos, se rechaza el archivo completo para evitar una conciliación arbitraria.
- Se muestra cualquier divisa CURDEF declarada. Una diferencia con la divisa nativa conocida de la cuenta destino bloquea la importación; nunca se aplica una conversión automática. Si no se puede verificar la divisa, la interfaz exige una confirmación explícita.
- Se requiere elegir explícitamente la cuenta destino. Los campos bancarios BANKID/BRANCHID/ACCTID no se consideran suficientes para identificar una cuenta de Actual de forma fiable, porque Actual no expone una correspondencia bancaria universal.
- Categorías y saldos del extracto no se importan. Se informa de los datos omitidos y de los movimientos rechazados antes de escribir.

## Previsualización, conciliación y cancelación

1. El navegador analiza el fichero y muestra el perfil, operaciones válidas, rechazadas, duplicados internos, avisos y campos omitidos. Los registros rechazados requieren una confirmación expresa para importar únicamente los válidos. OFX interpreta fechas e importes según el extracto; los ajustes de delimitador, separador decimal, formato de fecha y signo son exclusivos de CSV.
2. La API local ejecuta la previsualización con la opción `dryRun: true` de `@actual-app/api`. La interfaz muestra el número de nuevas operaciones y posibles coincidencias/actualizaciones detectadas por Actual.
3. La confirmación solo envía los registros validados. Antes de importar, el adaptador busca los `imported_id` en la cuenta destino mediante AQL oficial de Actual. Una coincidencia única idéntica se omite; una coincidencia única con campos importables modificados se actualiza en la transacción existente y se verifica; varias coincidencias bloquean el envío. Para nuevas operaciones usa `importTransactions` con `reimportDeleted: false`; Actual continúa siendo la fuente de verdad.
4. Cancelar limpia la confirmación pendiente y no hace ninguna escritura. Una segunda importación del mismo extracto genera los mismos `imported_id` mientras la exportación preserve la misma cuenta de origen y los FITID; no implica deduplicación infalible entre exportaciones bancarias distintas.

La previsualización no garantiza que Actual vaya a aceptar una escritura posterior: comprueba la respuesta de confirmación y muestra los resultados reales de `added` y `updated`. Si Actual devuelve errores, la API presenta conteos saneados sin exponer los errores internos del adaptador. Si la respuesta de una confirmación se pierde o es incierta, la interfaz no reenvía automáticamente la operación: permite consultar el historial del envío en el mismo formulario de recuperación cuando se conservan la cuenta y las fechas originales; después exige otra previsualización de solo lectura y autorizar manualmente cualquier envío posterior. Este control no ofrece atomicidad ni rollback.

## Privacidad

El parser procesa bytes en memoria en el navegador. En la selección manual no se conserva el fichero en el servidor. No se registran los conceptos, los FITID, las rutas locales o el contenido del extracto. No incluyas ficheros bancarios reales en issues, commits ni logs.

La implementación usa el flujo oficial soportado por Actual Budget: [referencia de la API](https://actualbudget.org/docs/api/reference/) y [guía de importación de movimientos](https://actualbudget.org/docs/transactions/importing/). La compatibilidad descrita aquí es deliberadamente más limitada que el conjunto total de formatos que pueda admitir Actual.
