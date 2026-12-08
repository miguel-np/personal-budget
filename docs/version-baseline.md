# Baseline de versiones y política de seguridad

**Baseline revisada: 8 de diciembre de 2026** (versiones contrastadas con `package.json` y `package-lock.json`). Las dependencias directas están fijadas a versiones exactas para reproducir el entorno. La fecha de esta tabla identifica la revisión de versiones, no garantiza que sigan siendo las últimas disponibles.

## Versiones principales

| Tecnología | Versión fijada | Fuente oficial |
|---|---:|---|
| Node.js Active LTS | 26.14.0 | [Release de seguridad](https://nodejs.org/en/blog/release/v26.14.0) · [Calendario](https://nodejs.org/en/about/previous-releases) |
| npm CLI | 12.2.3 | [Changelog oficial](https://docs.npmjs.com/cli/using-npm/changelog/) · [Requisitos Node.js](https://github.com/npm/cli/blob/latest/CHANGELOG.md) |
| Actual Budget server | 26.12.0 | [Release](https://github.com/actualbudget/actual/releases/tag/v26.12.0) |
| @actual-app/api | 26.12.0 | [API oficial](https://actualbudget.org/docs/api/) |
| Fastify | 5.12.8 | [Release](https://github.com/fastify/fastify/releases/tag/v5.12.8) · [Política LTS](https://fastify.dev/docs/latest/Reference/LTS/) |
| @fastify/helmet | 13.2.1 | [NPM](https://www.npmjs.com/package/@fastify/helmet) |
| Zod | 4.6.7 | [NPM](https://www.npmjs.com/package/zod) |
| React / React DOM | 19.3.1 | [Versiones React](https://react.dev/versions) |
| Vite (`apps/web`) | 8.4.1 | [Lanzamientos](https://vite.dev/releases) · [Release 8.3.8](https://github.com/vitejs/vite/releases/tag/v8.3.8) (copia hoisted usada por Vitest) |
| TypeScript | 6.0.3 | [Release oficial](https://github.com/microsoft/TypeScript/releases) |
| @types/node | 26.6.11 | [NPM](https://www.npmjs.com/package/@types/node) |
| typescript-eslint | 8.74.0 | [Release](https://github.com/typescript-eslint/typescript-eslint/releases) |
| Vitest + coverage | 5.1.2 | [Vitest 5.1](https://vitest.dev/blog/vitest-5-1) · [NPM](https://www.npmjs.com/package/vitest) |
| Playwright Test | 1.65.2 | [Release notes](https://playwright.dev/docs/release-notes) |
| MCP client SDK (interoperability tests) | `@modelcontextprotocol/client` 2.4.0 | [SDK v2 docs](https://ts.sdk.modelcontextprotocol.io/v2/) · [Protocol versions](https://ts.sdk.modelcontextprotocol.io/v2/protocol-versions) |
| ESLint | 10.16.0 | [Versiones ESLint](https://eslint.org/docs/latest/versions/) |
| minimatch (override, desarrollo) | 11.0.10 | [NPM](https://www.npmjs.com/package/minimatch) · [auditoría de seguridad](security-audit.md) |

## Actual Budget 26.12.0

- El servidor y `@actual-app/api` se actualizan conjuntamente a 26.12.0. La release añade claves API revocables por presupuesto, presupuestos hasta cinco años, filtros inclusivos «is between», informes trimestrales y etiquetas en móvil, además de correcciones de sincronización, búsqueda y edición. [Notas oficiales](https://actualbudget.org/blog/release-26.12.0/).
- Actual habilita Enable Banking y Akahu para todos los usuarios en esta release. Personal Budget no activa sincronización bancaria ni configura credenciales de proveedores; la actualización no habilita esas integraciones.
- La release corrige el escalado de importes en divisas sin decimales (por ejemplo, JPY, KRW y rial). Según las notas oficiales, algunos importes de presupuestos, reglas y programaciones introducidos antes de la corrección pueden requerir volver a introducirse; no se automatiza ninguna modificación de valores existentes.
- `compose.yaml` conserva 26.10.0 como origen predeterminado para impedir que `docker compose up` omita el control de transición. El servidor y SDK de la aplicación tienen como objetivo 26.12.0.
- La transición 26.10.0 → 26.11.0 ya está verificada por CI (PR #139, run 712). La transición 26.11.0 → 26.12.0 está verificada por CI en PR #213 (run 48064526490, 8-dic-2026): upgrade sintético, inventario, transferencias, splits, aceptación de categorías/importaciones y recuperación tras fallo inyectado. La prueba utiliza únicamente un presupuesto sintético aislado; no accede a datos de clientes.

## Actualizaciones de seguridad de noviembre de 2026

- **Node.js 26.14.0** es la versión LTS publicada el 30 de noviembre de 2026. Incluye npm 11.21.3, pero el proyecto fija npm CLI 12.2.3 por separado; npm 12 admite Node `>=26.0.0`. [Release Node](https://nodejs.org/en/blog/release/v26.14.0) · [Changelog npm](https://docs.npmjs.com/cli/using-npm/changelog/).
- **npm 12.2.3** es la versión estable fijada para desarrollo y CI. npm 12 bloquea scripts de instalación de dependencias salvo aprobación explícita en `allowScripts`, y deniega dependencias Git y tarballs remotos por defecto. El lockfile usa el registro npm oficial; `allowScripts` autoriza `better-sqlite3`, `esbuild` y `fsevents`, y `.npmrc` mantiene `strict-allow-scripts=true`. [Changelog](https://docs.npmjs.com/cli/using-npm/changelog/) · [Política de scripts](https://docs.npmjs.com/cli/commands/npm-install-scripts/).
- **Fastify 5.12.8** corrige [GHSA-3qgw-9275-xf8w](https://github.com/fastify/fastify/security/advisories/GHSA-3qgw-9275-xf8w). El aviso requiere la combinación de `handlerTimeout` distinto de cero y respuestas de streaming; no se encontró esa configuración en el runtime auditado. Se actualiza igualmente para incorporar la versión corregida.
- **Vite 8.3.8** incorpora la corrección para [GHSA-p4f5-76q4-ffq7](https://github.com/vitejs/vite/security/advisories/GHSA-p4f5-76q4-ffq7), que afecta a Vite 8.3.0–8.3.6 cuando el servidor de desarrollo está expuesto a la red. El script de desarrollo de este repositorio lo enlaza a `127.0.0.1`; la actualización elimina igualmente el uso de la versión afectada.

Se selecciona TypeScript 6.0.3, no la versión 7.0.2, porque la versión estable de typescript-eslint fijada en este proyecto declara compatibilidad de TypeScript menor que 6.1.0. Evitamos forzar peer dependencies incompatibles.

## Controles

- `.nvmrc` fija Node.js 26.14.0; `package.json` fija `packageManager: npm@12.2.3` y exige Node `>=26.14.0 <27` y npm `>=12.2.3 <13`.
- `@types/node` se fija en 26.6.11; su dependencia `undici-types` queda fijada en 8.9.0 en el lockfile.
- Las GitHub Actions de checkout y setup-node están fijadas por SHA completo; setup-node se actualiza a v7.2.0 en los workflows CI y Security.
- `actions/upload-artifact` v7.0.2 se fija al commit `cf430e030ddbb5b0abf93d22962f4752f3646cd9` y utiliza el runtime Node.js 24; publica cobertura y diagnósticos E2E con retención limitada.
- CI ejecuta `npm audit --audit-level=moderate`, lint, typecheck, pruebas con cobertura, build y auditoría de dependencias de producción.
- Ejecutar auditorías semanalmente y antes de cada release.
- Actualizar dependencias de forma deliberada, revisar lockfile y ejecutar pruebas.
- No aplicar `npm audit fix --force` sin evaluar cambios de major.
- Actual Budget se fija en Compose a una versión explícita; actualizaciones requieren backup y pruebas.

## Sobre “libre de vulnerabilidades”

No puede garantizarse ausencia de vulnerabilidades para siempre. Las bases de avisos pueden retrasarse, pueden existir fallos aún sin CVE y las dependencias indirectas también cuentan. Un `npm audit` sin hallazgos refleja únicamente los avisos conocidos del árbol de paquetes y el umbral elegido en el momento del análisis. Consulta [SECURITY.md](../SECURITY.md) para evidencias fechadas y límites.


## Tooling de CI y actualizaciones

- GitHub CodeQL Action v4.39.5 se fija al commit 915412ff23e8b7659517e607487dbeae018f2934; las actualizaciones semanales de GitHub Actions se gestionan con Dependabot y deben conservar el pin SHA completo.
- Dependabot revisa semanalmente npm workspaces y GitHub Actions. Agrupa actualizaciones patch/minor y major por separado; todas llegan como PR y deben superar la CI antes de integrarse.
- Las imágenes de Actual Budget no se actualizan automáticamente con Dependabot: `compose.yaml` no es reconocido por el updater Docker configurado y, además, la actualización debe pasar por `scripts/safe-update.ts`, backup cifrado, preflight y aceptación sintética. Consulta [actualizaciones seguras](safe-updates.md).
- Los informes de cobertura de Vitest se publican como artefactos de CI con retención de siete días. La cobertura ampliada incluye utilidades web ejercitadas por pruebas unitarias y diagnósticos runtime; los componentes visuales se verifican además mediante Playwright.
