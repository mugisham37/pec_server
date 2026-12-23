import { autoMatch, IMPORT_TYPES } from '../domain/import-rules.js';
import type { ImportType } from '../domain/import.js';
import { AppError } from '../shared/errors.js';

export type Mapping = Record<string, string>;

/** Auto-matched headers, overridden by what the user chose. Each field comes from one column. */
export function resolveMapping(type: ImportType, headers: string[], chosen: Mapping = {}): Mapping {
  const fields = IMPORT_TYPES[type].fields;
  const auto = autoMatch(headers, fields);
  const out: Mapping = {};
  const used = new Set<string>();
  for (const h of headers) {
    const field = h in chosen ? chosen[h] : auto[h]?.field;
    if (!field) continue;
    if (!fields.some((f) => f.key === field)) throw new AppError('invalid', `Unknown field "${field}".`);
    if (used.has(field)) throw new AppError('invalid', `Two columns are mapped to "${field}".`);
    used.add(field);
    out[h] = field;
  }
  return out;
}

export const mapRow = (data: Record<string, string>, mapping: Mapping): Record<string, string> =>
  Object.fromEntries(Object.entries(mapping).map(([header, field]) => [field, data[header] ?? '']));
