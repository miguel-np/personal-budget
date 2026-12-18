import { z } from 'zod';
import type { EconomicDownload, EconomicSeries, EconomicSource } from './economic-data-contract.js';

const Rows = z.object({
  COD: z.string(),
  FK_Unidad: z.literal(133),
  FK_Escala: z.literal(1),
  Data: z.array(z.object({
    FK_TipoDato: z.literal(1),
    FK_Periodo: z.number().int().min(1).max(12),
    Anyo: z.number().int().min(1900).max(2200),
    Valor: z.number().positive().nullable(),
    Secreto: z.boolean(),
  })).max(36),
});

function descriptor(id: string, seriesCode: string, group: string, table = '76125'): EconomicSeries {
  return {
    id, agency: 'Instituto Nacional de Estadística (INE)', dataset: 'Índice de precios de consumo, base 2025',
    operation: 'IPC', table, seriesCode, officialTableUrl: 'https://www.ine.es/jaxiT3/Tabla.htm?t=' + table,
    methodologyUrl: 'https://www.ine.es/metodologia/t25/metodologia_IPC_base_2025.pdf',
    dimensions: { geography: 'ES', group, measure: 'index-level', classification: 'ECOICOP v2' },
    unit: 'index', frequency: 'monthly', indexBase: 2025, adjustment: null,
    attribution: 'Fuente: Instituto Nacional de Estadística (INE), IPC base 2025, tabla ' + table + '.',
    reuseTermsUrl: 'https://www.ine.es/aviso_legal/',
  };
}

function monthNumber(year: number, month: number): number { return year * 12 + month - 1; }

function periodFromNumber(index: number): string {
  return String(Math.floor(index / 12)) + '-' + String((index % 12) + 1).padStart(2, '0');
}

function decode(series: EconomicSeries, input: unknown): EconomicDownload {
  const { COD, Data } = Rows.parse(input);
  if (COD !== series.seriesCode) throw new Error('Unexpected statistics series.');
  const rows = new Map<number, number | null>();
  for (const row of Data) {
    const month = monthNumber(row.Anyo, row.FK_Periodo);
    if (rows.has(month)) throw new Error('Duplicate observation month.');
    rows.set(month, row.Secreto ? null : row.Valor);
  }
  const last = rows.size ? Math.max(...rows.keys()) : 0;
  if (rows.size && last - Math.min(...rows.keys()) >= 36) throw new Error('Unexpected observation window.');
  const observations = last ? Array.from({ length: 36 }, (_, i) => {
    const month = last - 35 + i;
    return { period: periodFromNumber(month), value: rows.get(month) ?? null, publicationDate: null, revision: 'unknown' as const };
  }) : [];
  const complete = observations.length === 36 && observations.every((item) => item.value !== null);
  return {
    observations, coverage: complete ? 'complete' : 'incomplete',
    warnings: [
      'El INE no publica aquí la fecha de publicación ni el estado de revisión de cada observación.',
      ...(!complete ? ['Faltan observaciones en la ventana solicitada; no se imputan valores.'] : []),
    ],
  };
}

export const ineMonthlyCpi: EconomicSource = {
  catalogue: [
    descriptor('ine-cpi-general', 'IPC290751', 'general'),
    descriptor('ine-cpi-food', 'IPC290755', '01'),
    descriptor('ine-cpi-electricity', 'IPC291023', '0451', '76127'),
    descriptor('ine-cpi-natural-gas', 'IPC291843', '04521', '79184'),
    descriptor('ine-cpi-water-supply', 'IPC291827', '04411', '79184'),
  ],
  ttlMs: 24 * 60 * 60 * 1_000,
  requestUrl: (series) => 'https://servicios.ine.es/wstempus/js/ES/DATOS_SERIE/' + series.seriesCode + '?nult=36',
  decode,
};
