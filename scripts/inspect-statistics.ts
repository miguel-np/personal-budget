import { inspectCatalogue } from './statistics-catalogue.js';

try {
  if (process.argv.length !== 3) throw new Error();
  const report = await inspectCatalogue(process.argv[2]!);
  console.log(JSON.stringify(report, null, 2));
} catch {
  console.error('Catálogo no verificado. Comprueba el acceso, el esquema y el tema (epf, electricity, gas, telecom o households).');
  process.exitCode = 1;
}
