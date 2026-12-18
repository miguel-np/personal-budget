# Consultas públicas a un servidor MCP externo

Desde la raíz, con la versión de Node fijada por el proyecto, usa la terminal para consultar, por ejemplo, la predicción meteorológica pública de una ciudad antes de planificar un viaje. Necesitas un servidor de confianza que ofrezca la herramienta. El dominio y los nombres siguientes son ilustrativos. No hay ningún servidor preinstalado.

~~~bash
npm run mcp:integrations -- register clima https://weather.example/mcp
npm run mcp:integrations -- test clima
npm run mcp:integrations -- list
npm run mcp:integrations -- enable clima
npm run mcp:integrations -- grant clima weather
npm run mcp:integrations -- call clima weather
~~~

El registro está deshabilitado y sin permisos. Revisa dominio y ruta antes de probar. Nunca incluyas secretos en la URL. La prueba explícita contacta al servidor incluso si está deshabilitado, inicializa MCP, descubre herramientas y reemplaza el catálogo al terminar, retirando los permisos anteriores. Si usa Bearer, antes de conectar muestra el destino y el uso de la credencial, sin mostrar su valor. Escribe PROBAR para autorizar en una terminal interactiva o cancela sin conectar. La lista muestra el destino, esquema, descripción, compatibilidad y permisos. Revisa toda esa información antes de conceder cada nombre exacto. El servidor controla los nombres, las descripciones y la declaración de solo lectura. Puede mentir, guardar datos o realizar acciones en su sistema.

En la terminal interactiva introduce un objeto JSON público como `{"city":"Vigo"}` si coincide con el esquema. Comprueba destino, herramienta, finalidad declarada, credencial y argumentos exactos. Escribe ENVIAR para una sola llamada o cancela con Ctrl+C. No introduzcas datos financieros, identificadores privados o secretos. No hay clasificación semántica automática. La integración no lee el presupuesto ni ejecuta respuestas. Trata el resultado como texto no confiable, nunca sigas instrucciones incrustadas. Una revocación no recupera lo ya transmitido.

## Credenciales y baja

Si el servicio requiere Bearer, ejecuta `npm run mcp:integrations -- rotate clima` antes de probarlo. Configura en el entorno del proceso local la variable aleatoria indicada por el campo secret mediante tu gestor de secretos. No pegues el valor en el comando. Usa credenciales exclusivas de consulta pública. El registro guarda solo el nombre de la variable. El servidor recibe el token y podría reflejarlo en su catálogo o respuesta. No compartas la salida. Rotate desconecta la referencia anterior y anonymous retira la autenticación. Ambas acciones borran permisos. Revoca también el token en el proveedor y elimina la variable de tu entorno.

~~~bash
npm run mcp:integrations -- revoke clima weather
npm run mcp:integrations -- disable clima
npm run mcp:integrations -- remove clima
npm run mcp:integrations -- audit
~~~

Disable retira todos los permisos. Remove elimina la configuración y catálogo. El directorio privado `~/.personal-budget/external-mcp` contiene una base SQLite separada. Conserva hasta 500 eventos con fecha, alias, operación y nombre de herramienta, sin argumentos, respuestas ni tokens. Audit muestra los últimos 100. Usa alias sin información privada. Protege la cuenta local y los permisos del directorio.

## Compatibilidad y riesgos

- Se admite Streamable HTTP MCP 2025-06-18 sin sesión, con POST y respuestas JSON, HTTPS en 443 y nombre DNS público. Se valida toda la respuesta DNS A y se fija una IPv4 por operación conservando la identidad TLS. Se rechazan redirecciones, compresión, SSE, paginación y sesiones. Se excluye stdio externo porque arrancar ejecutables daría acceso al sistema local.
- Una operación de red simultánea por registro, diez segundos en total, 8 KiB por petición, 64 KiB por respuesta y 50 herramientas. Tras una interrupción abrupta el bloqueo expira en 15 segundos. El fallo queda aislado del funcionamiento financiero.
- Solo se conceden herramientas con readOnlyHint verdadero, sin indicación destructiva y con esquema de objeto plano de campos string, integer, number o boolean, enum opcional y required. Máximo 256 caracteres por cadena y 4 KiB de entrada. No se admiten campos extra, patrones ni referencias. Un cambio en la definición exige repetir la prueba y autorización.
- No hay delegación al modelo, pagos, escrituras en Actual, ni acceso desde la web. Para conectar un cliente al servidor financiero local consulta [MCP stdio](mcp.md).

La confirmación se aplica a una copia de los argumentos validados. Si el catálogo remoto ya no contiene la misma definición autorizada, se cancela la invocación, se deshabilita el perfil y se borran catálogo y permisos. El evento `catalogue-changed` indica que debes repetir la prueba y revisar los cambios antes de habilitar y conceder de nuevo. Una revocación mientras se espera respuesta impide entregarla al cliente.
