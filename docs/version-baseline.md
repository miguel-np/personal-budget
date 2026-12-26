# Baseline de versiones y política de seguridad

**Baseline revisada: 25 de diciembre de 2026** (versiones contrastadas con los manifiestos, el lockfile y los workflows). Las dependencias directas están fijadas a versiones exactas para reproducir el entorno. La fecha de esta tabla identifica la revisión de versiones, no garantiza que sigan siendo las últimas disponibles.

## Versiones principales

| Tecnología | Versión fijada | Fuente oficial |
|---|---:|---|
| Node.js Active LTS | 26.15.1 | [Aviso de seguridad](https://nodejs.org/en/blog/vulnerability/december-2026-json-parse-vulnerability) · [Calendario](https://nodejs.org/en/about/previous-releases) |
| npm CLI | 12.2.3 | [Changelog oficial](https://docs.npmjs.com/cli/using-npm/changelog/) · [Requisitos Node.js](https://github.com/npm/cli/blob/latest/CHANGELOG.md) |
| Actual Budget server | 26.12.0 | [Release](https://github.com/actualbudget/actual/releases/tag/v26.12.0) |
| @actual-app/api | 26.12.0 | [API oficial](https://actualbudget.org/docs/api/) |
| Fastify | 5.12.10 | [Aviso de seguridad](https://github.com/fastify/fastify/security/advisories/GHSA-7qrp-hgc9-5878) · [Política LTS](https://fastify.dev/docs/latest/Reference/LTS/) |
| @fastify/helmet | 13.2.1 | [NPM](https://www.npmjs.com/package/@fastify/helmet) |
| Zod | 4.6.7 | [NPM](https://www.npmjs.com/package/zod) |
| React / React DOM | 19.3.1 | [Versiones React](https://react.dev/versions) |
| Vite (`apps/web`) | 8.4.6 | [Release](https://github.com/vitejs/vite/releases/tag/v8.4.6) |
| @vitejs/plugin-react | 6.4.0 | [Release](https://github.com/vitejs/vite-plugin-react/releases/tag/plugin-react%406.4.0) |
| tsx (comandos locales) | 4.23.16 | [Release oficial](https://github.com/privatenumber/tsx/releases/tag/v4.23.16) |
| TypeScript | 6.0.3 | [Release oficial](https://github.com/microsoft/TypeScript/releases) |
| @types/node | 26.6.12 | [NPM](https://www.npmjs.com/package/@types/node) |
| typescript-eslint | 8.77.0 | [Release](https://github.com/typescript-eslint/typescript-eslint/releases/tag/v8.77.0) |
| Vitest + coverage | 5.1.2 | [Vitest 5.1](https://vitest.dev/blog/vitest-5-1) · [NPM](https://www.npmjs.com/package/vitest) |
| Playwright Test | 1.66.1 | [Release oficial](https://github.com/microsoft/playwright/releases/tag/v1.66.1) |
| SDK cliente MCP (desarrollo) | `@modelcontextprotocol/client` 2.6.0 | [SDK v2 docs](https://ts.sdk.modelcontextprotocol.io/v2/) · [Protocol versions](https://ts.sdk.modelcontextprotocol.io/v2/protocol-versions) |
| ESLint | 10.17.0 | [Versiones ESLint](https://eslint.org/docs/latest/versions/) |
| minimatch (override, desarrollo) | 11.0.27 | [NPM](https://www.npmjs.com/package/minimatch) · [auditoría de seguridad](security-audit.md) |

## Actual Budget 26.12.0

- El servidor y `@actual-app/api` se actualizan conjuntamente a 26.12.0. La release añade claves API revocables por presupuesto, presupuestos hasta cinco años, filtros inclusivos «is between», informes trimestrales y etiquetas en móvil, además de correcciones de sincronización, búsqueda y edición. [Notas oficiales](https://actualbudget.org/blog/release-26.12.0/).
- Actual habilita Enable Banking y Akahu para todos los usuarios en esta release. Personal Budget no activa sincronización bancaria ni configura credenciales de proveedores; la actualización no habilita esas integraciones.
- La release corrige el escalado de importes en divisas sin decimales (por ejemplo, JPY, KRW y rial). Según las notas oficiales, algunos importes de presupuestos, reglas y programaciones introducidos antes de la corrección pueden requerir volver a introducirse; no se automatiza ninguna modificación de valores existentes.
- `compose.yaml` fija la referencia inmutable de Actual 26.12.0 endurecido. La [política de runtime](../infrastructure/actual/approved-runtime.json) identifica la compilación, su plataforma y el contenido publicado; `.env.example` no permite sustituir la imagen.
- La [variante endurecida de Actual 26.12.0](hardened-actual.md) es el runtime aprobado. No se declara compatible una migración desde versiones o digests anteriores ni una recuperación completa con otra imagen o plataforma, aunque el servidor indique la misma versión.

## Compatibilidad y avisos de seguridad

- **Node.js 26.15.1** es la versión fijada de la rama LTS 26 y corrige el aviso CVE-2026-143945. Incluye npm 11.21.3, pero el proyecto fija npm CLI 12.2.3 por separado; npm 12 admite Node `>=26.0.0`. [Release Node](https://nodejs.org/en/blog/release/v26.15.1) · [Changelog npm](https://docs.npmjs.com/cli/using-npm/changelog/).
- **npm 12.2.3** es la versión estable fijada para desarrollo y CI. npm 12 bloquea scripts de instalación de dependencias salvo aprobación explícita en `allowScripts`, y deniega dependencias Git y tarballs remotos por defecto. El lockfile usa el registro npm oficial; `allowScripts` autoriza `better-sqlite3`, `esbuild` y `fsevents`, y `.npmrc` mantiene `strict-allow-scripts=true`. [Changelog](https://docs.npmjs.com/cli/using-npm/changelog/) · [Política de scripts](https://docs.npmjs.com/cli/commands/npm-install-scripts/).
- **Fastify 5.12.10** incluye la corrección del [aviso GHSA-7qrp-hgc9-5878](https://github.com/fastify/fastify/security/advisories/GHSA-7qrp-hgc9-5878). La actualización preventiva no cambia el enlace local de la API ni habilita HTTP/2.
- **Vite 8.4.6** incluye la corrección que se publicó en 8.3.8 para [GHSA-p4f5-76q4-ffq7](https://github.com/vitejs/vite/security/advisories/GHSA-p4f5-76q4-ffq7). El servidor de desarrollo se enlaza a `127.0.0.1`.

Se mantiene TypeScript 6.0.3 porque typescript-eslint 8.77.0 declara compatibilidad con TypeScript `>=4.8.4 <6.1.0`. No se fuerza la instalación de TypeScript 7 ni de otras versiones fuera de ese intervalo.

## Controles

- `.nvmrc` fija Node.js 26.15.1; `package.json` fija `packageManager: npm@12.2.3` y exige Node `>=26.15.1 <27` y npm `>=12.2.3 <13`.
- `@types/node` se fija en 26.6.12; su dependencia `undici-types` queda fijada en 8.9.0 en el lockfile.
- Las GitHub Actions de checkout y setup-node están fijadas por SHA completo; setup-node se actualiza a v7.2.0 en los workflows CI y Security.
- `actions/upload-artifact` v7.0.2 se fija al commit `cf430e030ddbb5b0abf93d22962f4752f3646cd9` y utiliza el runtime Node.js 24; publica cobertura y diagnósticos E2E con retención limitada.
- Ejecutar auditorías semanalmente y antes de cada release.
- Revisa el lockfile y no integres cambios sin que los controles de CI estén en verde.
- No aplicar `npm audit fix --force` sin evaluar cambios de major.
- Actual Budget se fija por digest inmutable en Compose y en la política de runtime. No hay transiciones de versión aprobadas; una futura actualización exige una nueva imagen verificada y compatibilidad acreditada.

## Sobre “libre de vulnerabilidades”

No puede garantizarse ausencia de vulnerabilidades para siempre. Las bases de avisos pueden retrasarse, pueden existir fallos aún sin CVE y las dependencias indirectas también cuentan. Un `npm audit` sin hallazgos refleja únicamente los avisos conocidos del árbol de paquetes y el umbral elegido en el momento del análisis. Consulta [SECURITY.md](../SECURITY.md) para evidencias fechadas y límites.


## Tooling de CI y actualizaciones

- [GitHub CodeQL Action v4.39.7](https://github.com/github/codeql-action/releases/tag/v4.39.7) se fija al commit `536ab0cf61cdc964bbc218ac93b5274e7c297b2c`; las actualizaciones semanales de GitHub Actions se gestionan con Dependabot y deben conservar el pin SHA completo.
- Dependabot revisa semanalmente npm workspaces y GitHub Actions. Agrupa actualizaciones patch/minor y major por separado; todas llegan como PR y deben superar la CI antes de integrarse.
- La imagen de Actual no se actualiza con Dependabot. Consulta la [política de actualización y recuperación](safe-updates.md); no se admite sustituir automáticamente el digest aprobado ni volver a una imagen anterior.
