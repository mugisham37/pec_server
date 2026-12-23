import { z } from 'zod';
import { ImportType } from '../domain/import.js';
import { MAX_IMPORT_COLUMNS, MAX_IMPORT_ROWS } from './parse.js';

const cells = z.record(z.string().max(100), z.string().max(500)).refine((r) => Object.keys(r).length <= MAX_IMPORT_COLUMNS, 'too many columns');
/** File header -> PEC field key ('' = ignore). */
const mapping = z.record(z.string().max(100), z.string().max(40));

export const createImportSchema = z
  .object({
    type: ImportType,
    fileName: z.string().trim().min(1).max(200),
    uploadKey: z.string().max(300).optional(),
    /** Rows already parsed by the client, instead of a file. */
    rows: z.array(cells).min(1).max(MAX_IMPORT_ROWS).optional(),
    mapping: mapping.optional(),
  })
  .refine((v) => !v.uploadKey !== !v.rows, 'Send uploadKey or rows.');

export const updateImportSchema = z.object({
  mapping: mapping.optional(),
  /** Cells the user fixed, by 1-based row number; keys are file headers. */
  fixes: z.array(z.object({ row: z.number().int().positive(), data: cells })).max(MAX_IMPORT_ROWS).optional(),
});
