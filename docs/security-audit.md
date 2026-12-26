# Auditoría focalizada de seguridad — 1 de diciembre de 2026

## Ficha y alcance

- **Repositorio:** `miguel-np/personal-budget`
- **Rama base revisada:** `main`
- **SHA base revisado:** [`2b4678f2bf7d596329551fbd079a8b9c855f2b27`](https://github.com/miguel-np/personal-budget/commit/2b4678f2bf7d596329551fbd079a8b9c855f2b27)
- **Áreas:** dependencias, secretos, SSRF, XSS y CSRF.
- **Método:** lectura estática de configuración, workflows, implementación y pruebas existentes; búsqueda de sinks DOM/HTML; revisión de límites de confianza y riesgos residuales.

Esta revisión no utiliza presupuestos, cuentas, movimientos, backups ni credenciales reales. Tampoco accede directamente a SQLite de Actual Budget ni envía datos financieros a servicios externos.

## Resultado ejecutivo

No se ha confirmado una vulnerabilidad explotable en las rutas de código examinadas. Se ha aplicado una defensa adicional en el documento HTML local de impresión: una CSP específica que bloquea scripts, objetos, formularios, cambios de base y recursos no permitidos, manteniendo únicamente el estilo inline necesario para la maquetación de impresión. Se añade una regresión unitaria para esa política.

La ausencia de un hallazgo confirmado no equivale a certificar el producto como libre de vulnerabilidades. Los resultados de auditoría de dependencias, Gitleaks y CodeQL deben comprobarse en los workflows asociados al SHA de la PR; no se atribuyen resultados que aún no se hayan ejecutado.

## 1. Dependencias y cadena de suministro

### Controles observados

- El repositorio mantiene un `package-lock.json` con `lockfileVersion: 3`; CI instala el árbol fijado mediante `npm ci`.
- `npm run audit` ejecuta `npm audit --audit-level=moderate` sobre el árbol completo.
- `npm run audit:production` ejecuta `npm audit --omit=dev --audit-level=moderate`.
- Las auditorías completa y de producción se ejecutan en [Security](../.github/workflows/security.yml). El workflow [CI](../.github/workflows/ci.yml) se centra en calidad, pruebas, build y aceptación; no duplica el análisis de dependencias.
- Las GitHub Actions de terceros observadas en los workflows están fijadas a SHA completos, no a tags mutables.
- CodeQL analiza JavaScript/TypeScript mediante la Action fijada a un SHA completo.

### Resultado y límite

El primer run de Security de esta PR (`46735195565`, sobre el SHA inicial `ffa2fabca02167fc2cd317d321ff677e60456d26`) detectó una vulnerabilidad crítica en `cross-spawn@7.0.6` y detuvo el job antes de Gitleaks. El paquete estaba marcado como dependencia de desarrollo (`dev: true`) y era requerido por los rangos transitivos `^7.0.5` de `@modelcontextprotocol/sdk` y `^7.0.6` de ESLint. No aparecía una copia adicional ni era una dependencia de producción en el lockfile revisado.

La revisión upstream identificó tres avisos relacionados en Windows: [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) (inyección de comandos con archivos batch), [GHSA-w3gc-668g-rf8f](https://github.com/moxystudio/node-cross-spawn/security/advisories/GHSA-w3gc-668g-rf8f) (detección eludible del comando batch) y [GHSA-m6qr-m48x-3xhh](https://github.com/moxystudio/node-cross-spawn/security/advisories/GHSA-m6qr-m48x-3xhh) (inyección de argumentos mediante barras inversas). La versión upstream [7.1.2](https://github.com/moxystudio/node-cross-spawn/blob/v7.1.2/CHANGELOG.md) incorpora las correcciones de 7.1.0/7.1.1 y corrige además la regresión de resolución de batch files en Windows introducida durante esa secuencia.

**Corrección aplicada:** `package-lock.json` actualiza la única entrada resuelta de `cross-spawn` de `7.0.6` a `7.1.2`, con tarball e integridad SHA-512 correspondientes. Los rangos existentes de `@modelcontextprotocol/sdk` y ESLint ya aceptan esa versión; no se modifica `package.json`, no se introduce override y no se cambia la versión mayor. Se debe confirmar con `npm ci`, ambas auditorías y el job Windows de la PR que el grafo se instala íntegramente y que no quedan copias vulnerables.

También se identificó el advisory [GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w) en `minimatch@11.0.9` (bypass de la ponderación de claves de caché del matcher compartido mediante claves de prototipo). La versión `11.0.9` estaba fijada explícitamente en `overrides.minimatch`, por lo que cambiar solo la entrada del lockfile habría dejado `npm ci` fuera de sincronía. **Corrección aplicada:** se actualizan conjuntamente `overrides.minimatch` en `package.json` y la única resolución de `package-lock.json` a `11.0.10`, con tarball e integridad SHA-512. Los rangos existentes de ESLint y TypeScript ESLint aceptan esa versión; sigue siendo dependencia de desarrollo. La actualización se debe validar con `npm ci`, las auditorías full/production y CI Linux/Windows sobre el SHA final.

La exposición es condicional: el advisory afecta a Windows cuando se pasan argumentos no confiables a comandos ejecutados a través de `cmd.exe`; estar en el árbol de desarrollo no demuestra por sí solo que el producto exponga un camino explotable. Sí representa riesgo para tareas de desarrollo/CI en Windows que utilicen las rutas vulnerables, por lo que se corrige en el lockfile.

El aviso [GHSA-x3pc-7mcg-p4r2](https://github.com/isaacs/minimatch/security/advisories/GHSA-x3pc-7mcg-p4r2) afecta a minimatch desde 11.0.8 hasta antes de 11.0.14 por retención excesiva de memoria en la caché. La corrección se mantiene en minimatch 11.0.27, que incorpora además las correcciones de [GHSA-p9q2-3w37-w9wr](https://github.com/isaacs/minimatch/security/advisories/GHSA-p9q2-3w37-w9wr) (coste excesivo de compilación de patrones) y [GHSA-69rp-mmxg-f33g](https://github.com/isaacs/minimatch/security/advisories/GHSA-69rp-mmxg-f33g) (retención excesiva de memoria incluso con patrones fijos). Se fija @isaacs/nonrecursive-glob-match 1.1.13 y se conserva brace-expansion 5.1.6. Las tres resoluciones del lockfile raíz pertenecen exclusivamente a las herramientas de desarrollo; la imagen de Actual tiene su propia cadena de suministro y no cambia con esta actualización.

Un resultado limpio de `npm audit` no demuestra que una dependencia sea segura, que no exista una vulnerabilidad aún no publicada ni que el código de instalación/build sea inocuo. El resultado actual debe obtenerse del job `dependency-and-secret-scan` y de `quality` para el SHA final de la PR.

## 2. Secretos y credenciales

### Controles observados

- Gitleaks se ejecuta en contenedor fijado por versión y digest SHA-256.
- El contenedor se ejecuta sin red, sin capacidades, con filesystem de solo lectura, usuario no privilegiado y `/tmp` efímero limitado.
- En PR y pushes se analiza el rango de commits entrante.
- Las ejecuciones programadas y manuales omiten el rango incremental para volver a inspeccionar el historial Git completo.
- El workflow usa `--redact` y evita publicar contenido sensible en el resultado.

### Resultado y límite

No se afirma aquí que el historial completo esté libre de secretos. El análisis incremental de una PR solo cubre los commits de esa contribución; la verificación completa del historial depende de la ejecución programada/manual de Security. Una detección histórica debe investigarse mediante el procedimiento privado de incidentes, sin copiar el secreto a issues, PR, logs o documentación. Eliminar un secreto del último árbol no invalida una posible exposición histórica: puede ser necesario revocarlo y rotarlo.

## 3. SSRF y conexiones salientes

### Proveedor SearXNG

La implementación de [web-search.ts](../services/api/src/web-search.ts) aplica las siguientes restricciones:

- Solo permite HTTPS para proveedores remotos; HTTP se admite únicamente para un endpoint loopback configurado explícitamente.
- Rechaza credenciales, rutas, query y fragmentos en la URL base.
- Resuelve todos los registros DNS disponibles y rechaza el destino si alguna dirección no supera la política de direcciones públicas.
- Fija una dirección resuelta para la conexión, evitando una segunda resolución DNS durante la petición.
- Rechaza respuestas 3xx en lugar de seguir redirecciones.
- Limita el timeout de configuración a 30 segundos, la consulta, el número de resultados y el tamaño de respuesta; comprueba tanto `Content-Length` como los bytes realmente recibidos.
- Solo acepta resultados HTTPS sin credenciales, puerto explícito, IP literal ni nombres locales como `.local` o `.internal`. Los namespaces institucionales requieren coincidencia con un host exacto aprobado.

[network-address.ts](../services/api/src/network-address.ts) mantiene una política conservadora para IPv4/IPv6, incluyendo rangos especiales y direcciones IPv4-mapped IPv6.

### Recuperación de documentos oficiales

[official-evidence.ts](../services/api/src/official-evidence.ts) no funciona como un fetch genérico: exige HTTPS, host exacto de una allowlist, resolución DNS pública y conexión fijada a una dirección validada. Rechaza redirecciones y estados no 200, limita cabeceras, timeout y bytes por clase de recurso y valida el tipo de contenido antes de interpretar el cuerpo. Los endpoints BOE se construyen desde un identificador validado y hosts fijos.

### Regresiones existentes examinadas

`services/api/tests/web-search.test.ts` cubre rangos IPv4/IPv6 especiales, IPv4-mapped IPv6, URL internas en resultados, subdominios no aprobados, redirecciones, endpoints remotos HTTP, destinos de metadata local y límites de bytes, entre otros casos.

### Riesgo residual

La revisión estática confirma el patrón de resolución y fijación DNS, pero no sustituye una prueba dinámica contra cambios de DNS reales, resolvers del entorno o fallos de red. La allowlist de hosts y el registro IANA de direcciones especiales requieren mantenimiento continuo. No se realizó una aceptación live contra SearXNG ni destinos oficiales.

## 4. XSS y generación de HTML

### Superficies examinadas

La búsqueda del repositorio no encontró usos de React `dangerouslySetInnerHTML`, `innerHTML` ni `insertAdjacentHTML` en los resultados indexados. Sí aparecen dos formas de `document.write` en exportaciones:

1. El documento imprimible común de [export-utils.ts](../apps/web/src/export-utils.ts), que compone el título escapado y recibe HTML de cuerpo construido por los exportadores.
2. Una página temporal fija en [ReportExportPanel.tsx](../apps/web/src/ReportExportPanel.tsx), cuyo contenido es una cadena literal estática de preparación y no contiene datos del usuario.

Los generadores de movimientos e informes escapan con `escapeHtml` los campos dinámicos que insertan en el HTML: descripciones, notas, nombres de cuentas/categorías, fechas, importes, etiquetas y advertencias. Las exportaciones XLSX escriben texto OOXML inline y escapan XML; CSV aplica neutralización de fórmulas a las columnas textuales.

### Corrección aplicada en esta auditoría

El documento imprimible incorpora CSP propia con `default-src 'none'`, `script-src 'none'`, `object-src 'none'`, `base-uri 'none'` y `form-action 'none'`; `style-src 'unsafe-inline'` queda limitado al documento porque su hoja de estilos se genera inline. Así, incluso si una futura regresión introduce markup activo en el cuerpo, el contexto imprimible no podrá ejecutar scripts ni cargar recursos por defecto.

Se conserva el escape contextual en los llamadores: la CSP es defensa adicional, no sustituto de codificación de salida. La prueba de `buildPrintableDocument` verifica la política además de la codificación de payloads HTML.

### Riesgo residual

`buildPrintableDocument` acepta deliberadamente un fragmento HTML, no texto plano. La seguridad de los datos sigue dependiendo de que los futuros llamadores escapen toda entrada no confiable y no incorporen atributos peligrosos ni markup de terceros. Las búsquedas de código son una ayuda de revisión y no constituyen una prueba formal de ausencia de sinks en código generado o no indexado.

## 5. CSRF y frontera HTTP local

[request-boundary.ts](../services/api/src/request-boundary.ts) se ejecuta desde el hook `onRequest` de [app.ts](../services/api/src/app.ts), antes del parseo del cuerpo y de los controladores. Comprueba:

- `Host` contra loopback y los orígenes/puertos expresamente configurados; rechaza valores duplicados, ambiguos y aliases arbitrarios.
- `Origin` mediante coincidencia exacta con la allowlist y rechaza `null`, valores inesperados o duplicados.
- `Referer`, cuando está presente, mediante origen exacto permitido.
- `Sec-Fetch-Site`, rechazando `cross-site` y valores inválidos.
- Métodos seguros `GET`, `HEAD` y `OPTIONS`; los demás se tratan como métodos no seguros.

Las pruebas de [request-boundary.test.ts](../services/api/tests/request-boundary.test.ts) cubren hosts, puertos, aliases, orígenes nulos/malformados/duplicados, Referer, Fetch Metadata y compatibilidad local.

### Riesgo residual explícito

La API conserva el acceso de herramientas locales sin cabeceras de navegador. Con `APP_ACCESS_TOKEN`, exige una credencial también a estas herramientas. MagicDNS requiere esa configuración. Véase [Operación local](operations.md).

## Matriz de resultados

| Área | Resultado de revisión | Evidencia y límite |
|---|---|---|
| Dependencias | Controles presentes; resultado de ejecución pendiente | `npm ci` en CI; auditorías full/prod y Gitleaks en Security, además de CodeQL. Debe revisarse el resultado del SHA final. |
| Secretos | Controles presentes; historial completo no certificado | Gitleaks está fijado y aislado. PR/push son incrementales; el historial completo depende de runs programados/manuales. |
| SSRF | Mitigaciones estáticas verificadas; aceptación live pendiente | Resolución completa, filtro de direcciones, DNS pinning, HTTPS, no redirects, límites y allowlist exacta. |
| XSS | Sin explotación confirmada en las rutas examinadas; defensa adicional aplicada | Callers escapan los datos; CSP añadida al documento imprimible y cubierta por test. El helper sigue aceptando HTML de confianza. |
| CSRF | Defensa de navegador y autenticación configurable | Host/Origin/Referer/Fetch Metadata en `onRequest`; automatización local origin-less continúa admitida. |

## Validación pendiente y criterios de cierre

Antes de integrar deben completarse y verificarse los workflows de la PR sobre su último SHA:

- [ ] CI: instalación reproducible, pruebas de scripts, lint, typecheck, cobertura, build, E2E y jobs de Windows/Actual.
- [ ] Security: auditorías npm completa y de producción, Gitleaks sobre el rango de la PR y CodeQL.
- [ ] Confirmar que no hay checks pendientes, fallidos, conflictos o revisiones bloqueantes.
- [ ] Revisar el diff final y comprobar que el resultado de los workflows corresponde al último commit.

No forman parte de esta aceptación: pentest externo, escaneo live de DNS/SSRF, revisión manual de tráfico saliente SearXNG, revisión de todos los logs operativos de un entorno instalado o certificación de exposición pública. No deben describirse como superados por tener CI verde.
