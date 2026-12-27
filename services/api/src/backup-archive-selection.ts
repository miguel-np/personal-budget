import { backupCreatedAt } from '@personal-budget/app-config';
import { z } from 'zod';

export const BackupArchiveSelectionSchema = z.object({
  label: z.string().refine(label => backupCreatedAt(label) !== null),
  modifiedAt: z.iso.datetime({ precision: 3 }),
  sizeBytes: z.number().int().positive(),
}).strict();

export type BackupArchiveSelection = z.infer<typeof BackupArchiveSelectionSchema>;
