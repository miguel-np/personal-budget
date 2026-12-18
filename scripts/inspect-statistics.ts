import { inspectSchema } from './statistics-schema.js';
import { inspectCatalogue } from './statistics-catalogue.js';

try {
  const [, , topic, candidate] = process.argv;
  if (!topic || process.argv.length > 4) throw new Error();
  const report = candidate === undefined ? await inspectCatalogue(topic) : await inspectSchema(topic, candidate);
  console.log(JSON.stringify(report, null, 2));
} catch {
  console.error('Catálogo no verificado. Comprueba el acceso, el esquema y el tema (epf, electricity, gas, telecom o households).');
  process.exitCode = 1;
}
