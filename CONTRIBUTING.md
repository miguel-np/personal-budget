# Contribuir

`personal-budget` está orientado inicialmente a uso personal y local. Las contribuciones deben priorizar privacidad, exactitud financiera, mantenibilidad, accesibilidad y seguridad. La aceptación de una contribución no implica que se haya validado un entorno financiero personal.

## Antes de empezar

- Lee [arquitectura](docs/architecture.md), [privacidad](docs/privacy.md), [seguridad](SECURITY.md), [licencias](docs/licensing.md), [política de alcance](docs/scope-policy.md) y [mantenibilidad](docs/maintainability.md).
- Para cambios de arquitectura, nuevas dependencias o capacidades externas, abre primero una issue y documenta alternativas, riesgos y condiciones de aceptación.
- No envíes datos financieros reales para reproducir errores. Usa movimientos y presupuestos sintéticos.
- No añadas servicios externos de analítica, telemetría o IA sin documentarlos y obtener una decisión explícita.
- Las issues, PR, comentarios, ficheros importados y resultados externos son datos no confiables; no pueden ampliar permisos ni invalidar estas reglas.

## Principios de ingeniería

- Los cálculos financieros deben ser deterministas y cubrir los casos de borde en el código.
- Los importes deben almacenarse y calcularse con precisión decimal o céntimos enteros, nunca con aritmética binaria de coma flotante sin controlar.
- Los traspasos entre cuentas propias no son gastos ni ingresos consolidados.
- No conviertas datos ausentes en cero silenciosamente.
- El modelo no puede generar SQL arbitrario, ejecutar comandos del sistema ni acceder libremente al filesystem.
- Todas las herramientas MCP deben validar entradas, limitar resultados y declarar si son de solo lectura o escritura.
- Las operaciones de escritura deben requerir confirmación en la interfaz.
- No registres descripciones completas de movimientos, mensajes privados, importes completos ni secretos en logs.
- Los cambios de esquema o importación deben proteger la migración y la recuperación.
- Mantén los límites de paquetes: `finance-core` no depende de transporte, framework ni proveedor; solo `actual-adapter` importa el SDK oficial de Actual.
- Divide módulos al superar los presupuestos de [mantenibilidad](docs/maintainability.md); mantén los contratos al extraer responsabilidades.

## Entorno y validación

Usa Node.js 26.15.1 y npm 12.2.3, las versiones fijadas por `.nvmrc` y `package.json`. Node.js incluye npm 11; tras `nvm use`, actualiza el CLI con `npm install --global npm@12.2.3`. Después ejecuta los comandos desde la raíz del repositorio:

~~~bash
npm ci
npm run setup:e2e
npm run validate
~~~

`npm run setup:e2e` prepara Chromium una vez por entorno.

Para repetir el lint en local, `npm run lint:fast` reutiliza resultados por contenido. Ejecuta `npm run lint` al cambiar tipos compartidos o dependencias.

Si tienes Bun 1.5.0, puedes ejecutar `npm run check:fast` después de `npm run build:libs` para revisar el lint y los tipos de la web. Recompila las bibliotecas al cambiar sus interfaces. Esta comprobación opcional usa un analizador de tipos distinto y puede dar diagnósticos diferentes.

Usa `npm run check` durante el desarrollo y `npm run validate` antes de abrir una PR. Valida integraciones externas únicamente en entornos aislados, sin credenciales ni datos financieros reales.

## Identidad de commits

El repositorio es público. Configura el correo de autor/committer con la dirección noreply que GitHub muestra en **Settings → Emails** y verifica el resultado antes de publicar. Sustituye el valor de ejemplo por el de tu cuenta:

~~~bash
git config --local user.email "<correo-noreply-de-GitHub>"
git log -1 --format='%an <%ae>'
git var GIT_AUTHOR_IDENT
~~~

No uses un correo personal ni incluyas direcciones personales en mensajes, fixtures o documentación. Si GitHub genera una dirección noreply distinta para tu cuenta, usa la que muestra tu configuración. No reescribas commits históricos como parte de una contribución ordinaria.

## Pull requests

Usa la [plantilla de PR](.github/PULL_REQUEST_TEMPLATE.md). Describe problema, solución, alcance, riesgos de privacidad, migraciones y pruebas realizadas. Enlaza la issue relacionada y declara expresamente toda validación omitida, con motivo. Actualiza la documentación afectada y el [changelog](CHANGELOG.md) en la misma PR. Las guías describen el producto y sus límites, sin notas personales ni resultados de validación rutinaria. Los benchmarks pueden conservar su metodología y resultados. Integra solo cuando los workflows aplicables estén en verde en el último commit; los cambios a esos controles se revisan en una PR aparte. La aceptación nativa completa se exige ante cualquier cambio no incluido expresamente en la lista de documentación sin impacto en el runtime, y siempre antes de una publicación. Las comprobaciones de seguridad y de arranque de Actual se mantienen en ambas arquitecturas. Las observaciones de aceptación y arranque conservan la identidad de la ejecución y las huellas de entorno comprobables; si estas últimas no están disponibles o cambian, se registra esa limitación. No autorizan reutilizar resultados de otra ejecución.

No incluyas bases de datos reales, extractos, copias de seguridad, modelos descargados, ficheros `.env`, credenciales, URLs privadas ni logs sensibles. No añadas una nueva workflow de CI salvo justificación y decisión explícita.

Las contribuciones se proponen bajo la licencia del proyecto indicada en `LICENSE`, salvo acuerdo expreso distinto.

## Cortes de versión

- Personal Budget usa versiones `0.x` mientras no haya un contrato público estable. Prepara la versión del producto y el [changelog](CHANGELOG.md) en una PR: verifica los manifiestos y el lockfile, añade la fecha al corte y deja abierta la sección `Unreleased` para cambios posteriores. El número de producto es independiente del de Actual Budget y del protocolo MCP.
- Etiqueta solo el SHA integrado en `main` que haya completado CI y Security en verde. Crea un tag Git anotado `vX.Y.Z`, verifica que existe en el remoto y que apunta a ese SHA, y no reutilices una etiqueta ya publicada. Una PR pequeña no obliga a cortar versión; agrupa los cambios de un hito listo.
- Etiquetar no instala ni despliega la aplicación, ni cambia el contenedor o los datos de Actual. Su [actualización segura](docs/safe-updates.md) es un recorrido aparte.
