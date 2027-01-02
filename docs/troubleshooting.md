# Resolución de problemas

Esta guía reúne comprobaciones seguras para los errores más habituales. Antes de cambiar configuración o borrar archivos, identifica el problema. **No borres `.local`, volúmenes Docker ni bases de datos para intentar reparar un servicio.**

## 1. La aplicación web no abre

Comprueba que el runtime está iniciado y que has abierto la dirección correcta:

- Uso diario: http://127.0.0.1:4173
- Desarrollo Vite: http://127.0.0.1:5173

Deja abierta la terminal donde ejecutas la aplicación. En desarrollo, `npm run dev` muestra los registros de API y Vite en esa misma terminal; si uno de los procesos termina, el supervisor detiene el otro. En uso diario, `npm run start:local` mantiene el runtime compilado activo.

Si la web no responde, revisa los mensajes de esa terminal y ejecuta `npm run doctor` en otra. Comprueba también que no haya otra instancia de Personal Budget ocupando los puertos 3000, 4173 o 5173. No mates procesos desconocidos para liberar un puerto.

## 2. La API no responde

La API local utiliza `127.0.0.1:3000`.

```bash
curl http://127.0.0.1:3000/health
curl http://127.0.0.1:3000/ready
```

`/health` comprueba que la API responde. `/ready` informa del estado de configuración del presupuesto; un estado `not_configured` no significa que el proceso esté apagado.

Comprueba el puerto antes de detener procesos:

```bash
ss -ltnp | grep ':3000'
```

No mates procesos desconocidos. Si hay una instancia de Personal Budget en ejecución, deténla desde su terminal con Ctrl+C.

## 3. Actual Budget no abre

```bash
docker --context default compose --file compose.yaml --project-name personal-budget-hardened ps
docker --context default compose --file compose.yaml --project-name personal-budget-hardened logs --tail=100 actual
```

Comprueba que el contenedor está activo y que el puerto 5006 no está ocupado. Actual se publica en loopback, no en la red local.

No elimines `.local/hardened/actual-server-data` ni el contenedor con volúmenes para solucionar un fallo. Si necesitas recuperar datos, sigue el procedimiento de [backup y restauración](backup-restore.md).

## 4. Personal Budget no encuentra el presupuesto

En Personal Budget, pulsa **Actualizar lista** si esperas que aparezca un presupuesto. Con datos de aplicación y caché nuevos, el asistente permite revisar y abrir uno existente no cifrado en el mismo servidor local endurecido, con contraseña y usuario único. Si el servidor está vacío y no existen datos anteriores, permite revisar y crear el primero. No se admiten nombres repetidos que no se puedan distinguir ni se sustituyen datos anteriores.

Si aparece «No se ha podido confirmar el resultado de la configuración», no repitas la creación o conexión inicial, aunque hayas reiniciado la aplicación. **Consultar estado** no repite la operación ni confirma una configuración pendiente. Conserva la configuración privada, los datos y las copias; no borres archivos para desbloquear la configuración. Tras reiniciar, pulsa **Revisar recuperación**. Si aparece el nombre correcto, pulsa **Confirmar recuperación**. Se exige una identidad registrada, una única caché local coherente y una comprobación independiente del servidor. Si faltan pruebas o hay archivos ambiguos, conserva todo y no repitas el alta. Tampoco se pueden crear copias ni restaurar datos mientras exista una configuración pendiente o su estado no se pueda verificar.

Si una copia iniciada desde Configuración no termina o muestra un resultado incierto, pulsa **Comprobar estado**. No vuelvas a confirmar la solicitud ni elimines archivos para desbloquear la operación. El aviso distingue una copia verificada de la disponibilidad de la aplicación; una copia puede estar creada aunque el servicio no haya vuelto. **Comprobar si se puede iniciar una nueva copia** solo comprueba la disponibilidad. Si no lo confirma, conserva la configuración y las copias, junto con su clave y los comprobantes, y consulta la [guía de copias de seguridad](backup-restore.md).

Si no hay una configuración pendiente y la conexión falla, comprueba en el archivo privado `.env`:

- `ACTUAL_SERVER_URL=http://127.0.0.1:5006`
- `ACTUAL_SERVER_PASSWORD` coincide con la contraseña configurada en el servidor.
- Si ya has fijado un presupuesto inicial, `ACTUAL_BUDGET_ID` contiene su Sync ID correcto.

El Sync ID no es una contraseña y no hace falta introducirlo al crear el primer presupuesto desde Personal Budget. No compartas esos valores.

## 5. Error de permisos en .local

La preparación aprobada crea los directorios privados con tu usuario Linux. Si detecta una carpeta, configuración o propietario incompatible, no modifica los datos existentes. Conserva `.env`, `.local` y las copias; no cambies permisos ni propietarios de forma recursiva para forzar el arranque.

No ejecutes `npm ci` ni los scripts de Personal Budget con sudo. Consulta [Instalación](installation.md) y ejecuta el diagnóstico.

## 6. Node.js o npm tienen una versión incorrecta

Desde la raíz del repositorio:

```bash
nvm install
nvm use
npm install --global npm@12.2.3
node --version
npm --version
```

Debes obtener Node 26.15.1 y npm 12.2.3. Si la API se detiene por una versión de Node.js incompatible, ejecuta `nvm install` y `nvm use` desde la raíz del proyecto. Después, comprueba npm y vuelve a iniciar la aplicación. Node 26 incluye npm 11; actualiza npm con el comando anterior. Si `nvm` no existe, revisa su instalación y vuelve a abrir Ubuntu.

## 7. Docker no responde desde WSL2

Comprueba `docker --version`, `docker compose version` y `docker info`. Si usas Docker Desktop, revisa que la integración WSL2 esté activada para tu distribución Ubuntu. No arranques dos motores Docker distintos sin saber cuál gestiona el contenedor de Actual.

## 8. Ollama no responde

Ollama es opcional. Comprueba:

```bash
ollama list
curl http://127.0.0.1:11434/api/tags
```

Verifica que `OLLAMA_MODEL` coincide con un modelo instalado y que `AI_ENABLED=true`. Si falla, desactiva la IA y continúa utilizando las funciones deterministas; el resto de la aplicación no debe depender del modelo.

## 9. La búsqueda web no funciona

La búsqueda requiere `AI_ENABLED=true`, `WEB_SEARCH_ENABLED=true`, un modelo compatible con tool calling y SearXNG accesible. Además, cada consulta necesita consentimiento explícito.

Un error de compatibilidad del modelo no debe provocar una búsqueda alternativa ni enviar una consulta no confirmada. Consulta [Búsqueda web](web-search.md) y revisa el proveedor sin compartir consultas privadas o logs sensibles.

## 10. La importación falla o aparecen duplicados

- Comprueba el formato y las columnas del archivo.
- Revisa fechas, separadores decimales y signo de cargos/abonos.
- Comienza con un periodo pequeño.
- Revisa la previsualización y los posibles duplicados.
- Haz backup antes de repetir una importación amplia.

No compartas el extracto real para pedir ayuda. Utiliza un ejemplo sintético que reproduzca el formato.

## 11. Los totales no coinciden

Comprueba que comparas el mismo periodo, ámbito de cuentas y divisa. Revisa transferencias internas, reembolsos, movimientos divididos, categorías ausentes y tipos de cambio manuales.

Los importes sin moneda conocida o sin conversión válida no se agregan como si fueran EUR. Un saldo desconocido no se sustituye por cero.

## 12. Información segura para solicitar ayuda

Puedes compartir:
- Sistema operativo y versión de WSL2.
- Versiones de Node, npm, Docker y Compose.
- Comandos ejecutados.
- Mensaje de error después de retirar rutas privadas, tokens, identificadores y datos financieros.
- Pasos de reproducción con datos sintéticos.

No compartas CSV/OFX reales, descripciones, IBAN, saldos, Sync IDs privados, tokens, contraseñas, `.env`, backups, bases de datos ni documentos justificativos.
