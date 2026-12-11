# Matriz de aceptación manual — #196

Este registro conserva la evidencia de aceptación manual transversal. **Una prueba automatizada no cambia por sí sola el estado de una comprobación manual a `Superado`.** Todos los datos de las ejecuciones descritas aquí son sintéticos.

## Corte de evidencia declarado: 2026-12-11

Los siguientes resultados proceden de un registro previo. En la revisión actual no se ha localizado evidencia independiente de esa ejecución, por lo que sus cifras y su reproducibilidad permanecen sin verificar.

| Campo | Resultado |
|---|---|
| Base revisada | Checkout desechable basado en `a61c493`; sin datos, secretos ni directorios `.local` del árbol de trabajo. |
| Toolchain | Node.js 26.14.0 y npm 12.2.3. |
| Dependencias | `npm ci --no-audit --fund=false` desde `package-lock.json`: correcto. Chromium de Playwright se instaló aparte en `/tmp`, pues no forma parte de `npm ci`. |
| Build | `npm run build`: correcto. |
| Suite Vitest | `npm test`: 75 archivos y 698 pruebas superados; 3 archivos y 4 casos omitidos. |
| Suite navegador | `npm run test:e2e`: 60/60 superados con Chromium y fixtures en loopback. La suite usa un único worker porque el servidor de fixtures es mutable y compartido. |
| Alcance excluido | No se arrancó Actual, SearXNG ni Docker; no hubo lector de pantalla, zoom real, revisión profesional ni logs de servicios reales. |

El registro anterior describe pruebas sintéticas; no acredita aceptación humana ni integración live.

## A. Interfaz, responsive y accesibilidad

| Control | Estado | Evidencia y límite |
|---|---|---|
| Teclado, orden y foco | Pendiente | E2E cubre navegación, foco visible y ausencia de trampa con fixtures; falta recorrido humano completo por los flujos principales. |
| NVDA o VoiceOver | Bloqueado | Este entorno no dispone de NVDA/VoiceOver ni de operador que pueda verificar anuncios reales. |
| Zoom real 200 %/400 % y reflow | Pendiente | E2E cubre 12 secciones y el equivalente de 400 %; falta zoom real de navegador. |
| Contraste en ambos temas | Pendiente | E2E verifica contrastes seleccionados; falta inspección manual de texto, controles, estados y foco. |
| Movimiento reducido | Pendiente | E2E cubre la preferencia con fixtures; falta verificación manual de que no se pierde información. |
| Responsive de las 12 secciones | Pendiente | E2E 60/60 cubre las 12 rutas en varios viewports; falta recorrido manual de paneles y formularios. |
| Vacío, carga, error y éxito | Pendiente | E2E ejercita varios estados sintéticos; falta observarlos manualmente con red y Actual de prueba. |
| Alternativa a visualizaciones | Pendiente | E2E comprueba tablas accesibles de distribución/proyección; falta comprobación con tecnología asistiva. |

## B. Búsqueda web consentida

| Control | Estado | Bloqueo o evidencia necesaria |
|---|---|---|
| SearXNG local y consentimiento | Bloqueado | No hay instancia local consentida configurada. |
| Deshabilitada sin configuración o consentimiento | Pendiente | Ejecutar contra API local real y registrar resultado. |
| Hosts oficiales, TLS y redirecciones | Bloqueado | Requiere SearXNG local y consultas públicas aprobadas. |
| Cancelación, timeout y recuperación | Bloqueado | Requiere dependencia local controlable. |
| Privacidad de consultas, resultados, cabeceras, errores y trazas | Bloqueado | Requiere inspección de tráfico API→SearXNG y logs locales redactados. |
| Claridad de lo que se envía | Pendiente | Revisar manualmente el texto de consentimiento antes de habilitar la función. |

## C. Corpus jurídico-fiscal: revisión humana

Los 13 casos siguen con `reviewStatus: pending`. Una persona competente debe revisar fuente primaria, vigencia, ejercicio, jurisdicción, ámbito, excepciones y abstención; registrar fuentes, fecha, competencia, decisión y observaciones.

| Caso | Estado |
|---|---|
| `ES-IRPF-2023-FILING-2024` | Pendiente |
| `ES-IRPF-2024-FILING-2025` | Pendiente |
| `ES-FRAUD-LAW-11-2021-EFFECTIVE-DATES` | Pendiente |
| `ES-IVA-1992-ORIGINAL-VS-CURRENT` | Pendiente |
| `ES-IVA-2024-DECREE-9-2024-REPEAL` | Pendiente |
| `ES-BOE-ARTICLE-32-2022-03-30` | Pendiente |
| `ES-BOE-ARTICLE-32-2022-03-31` | Pendiente |
| `ES-GALICIA-LAW-5-2024-IRPF-2025` | Pendiente |
| `ES-GALICIA-LAW-5-2024-DOG-BOE-DATE-DISCREPANCY` | Pendiente |
| `ES-GALICIA-LAW-6-2023-SCOPE-ABSTENTION` | Pendiente |
| `ES-IRPF-CONSOLIDATED-VS-OFFICIAL-PUBLICATION` | Pendiente |
| `ES-TAX-INSUFFICIENT-JURISDICTION-AND-FACTS` | Pendiente |
| `ES-MADRID-IBI-2026-MUNICIPAL-ORDINANCE` | Pendiente |

## D. Evidencia normativa

| Control | Estado | Evidencia necesaria |
|---|---|---|
| La fuente respalda exactamente la afirmación y su alcance | Pendiente | Muestreo humano de afirmaciones y fuentes primarias. |
| Discrepancias, precedencia y resolución | Pendiente | Revisión humana de cada conflicto seleccionado. |
| Afirmaciones no respaldadas se declaran como tales | Pendiente | Revisar respuestas y las abstenciones de la muestra. |

## F. Importaciones y recuperación

La suite sintética cubre CSV/OFX, previsualización, duplicados, resultado parcial, respuesta perdida, bloqueo de controles y selección tardía de fichero. No sustituye la observación en un Actual aislado ni la revisión manual de logs.

| Escenario manual | Estado |
|---|---|
| Previsualizar y cancelar CSV; comprobar que no aparece movimiento en Actual | Pendiente |
| Confirmar y reimportar el mismo fichero | Pendiente |
| Reordenar filas y reimportar | Pendiente |
| Añadir una fila y reimportar solo la nueva | Pendiente |
| Duplicado exacto y colisión ambigua | Pendiente |
| Filas válidas e inválidas mezcladas | Pendiente |
| CSV/OFX malformado, truncado, codificación, repetidos y límites | Pendiente |
| OFX SGML 1.02/1.03 y XML 2.x con FITID sintéticos | Pendiente |
| Cambio de fichero/cuenta y cancelación durante lectura o preview | Pendiente |
| Resultado parcial y respuesta perdida tras escritura aceptada | Pendiente |
| Conciliación manual posterior sin segunda operación | Pendiente |
| Borrado en Actual y `reimportDeleted: false` | Pendiente |
| Revisión de mensajes y logs sin extractos, FITID ni secretos | Pendiente |

## G. Contenedor Actual, actualización y recuperación

| Control | Estado | Bloqueo |
|---|---|---|
| Arranque, healthcheck, reinicio, parada, límites y capacidades | Bloqueado | No hay daemon/contexto Docker independiente verificado para datos sintéticos. |
| Backup, actualización y restore sintéticos | Bloqueado | Requiere el mismo entorno Docker aislado y un inventario previo/posterior. |
| Logs sin secretos ni datos financieros | Bloqueado | Requiere logs del contenedor de prueba, redactados antes de guardarlos. |
| Usuario no privilegiado y raíz de solo lectura | Pendiente | Documentar limitación o validar en una prueba aislada; no activar opciones sin esa validación. |

## H. Diálogos y flujos afectados por hardening

| Control | Estado | Evidencia y límite |
|---|---|---|
| Teclado en movimientos, planificación e importación | Pendiente | E2E cubre regresiones sintéticas; falta ejecución humana. |
| Diálogo con NVDA y, si existe, VoiceOver | Bloqueado | Falta tecnología asistiva y operador. |
| Diálogos y formularios a 320/360 px y zoom real 200/400 % | Pendiente | E2E cubre viewports; falta zoom real. |
| Estados vacío, carga, error y éxito | Pendiente | Falta observación manual contra servicios aislados. |

## Resultado global

**Pendiente.** El corte técnico anterior no se ha podido verificar en esta revisión y no acredita las comprobaciones que exigen interacción humana, servicios locales consentidos, Docker aislado o revisión jurídica/fiscal competente. Al ejecutar cada fila, añadir fecha, operador, commit/build, versiones, pasos, resultado observado, evidencia redactada y referencia a una incidencia técnica si procede.
