import { readSheet } from 'read-excel-file/node';
import { AppError } from '../shared/errors.js';

export const MAX_IMPORT_ROWS = 5_000;
export const MAX_IMPORT_COLUMNS = 50;
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** RFC 4180 (port of pec_web lib/csv.ts): quoted cells, CRLF/LF/CR, BOM, `;` or tab sniffed from line one. */
export function parseCsv(text: string): string[][] {
  const s = text.replace(/^\ufeff/, '');
  const first = s.split(/\r\n|\n|\r/, 1)[0] ?? '';
  const count = (c: string) => first.replace(/"[^"]*"/g, '').split(c).length - 1;
  const d = count(';') > count(',') ? ';' : count('\t') > count(',') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === d) {
      row.push(cell);
      cell = '';
    } else if (c === '\r' || c === '\n') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  while (rows.length && rows[rows.length - 1].every((c) => c === '')) rows.pop();
  return rows;
}

const text = (v: unknown) => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v));

/** First row = headers. Returns rows keyed by header. */
export function toTable(grid: string[][]) {
  const [head, ...data] = grid;
  if (!head || !data.length) throw new AppError('invalid', 'The file needs a header row and at least one data row.');
  const headers = head.map((h) => h.trim());
  if (headers.length > MAX_IMPORT_COLUMNS) throw new AppError('invalid', `At most ${MAX_IMPORT_COLUMNS} columns.`);
  if (new Set(headers.filter(Boolean)).size !== headers.filter(Boolean).length) throw new AppError('invalid', 'Two columns have the same header.');
  if (data.length > MAX_IMPORT_ROWS) throw new AppError('invalid', `At most ${MAX_IMPORT_ROWS} rows per file. Split the file.`);
  return { headers: headers.filter(Boolean), rows: data.map((r) => Object.fromEntries(headers.flatMap((h, i) => (h ? [[h, r[i] ?? '']] : [])))) };
}

export async function readTable(file: Buffer, mime: string) {
  if (mime !== 'text/csv' && mime !== XLSX_MIME) throw new AppError('invalid', 'Upload a CSV or XLSX file.');
  if (mime === 'text/csv') return toTable(parseCsv(file.toString('utf8')));
  const sheet = await readSheet(file).catch(() => {
    throw new AppError('invalid', "That spreadsheet can't be read.");
  });
  return toTable(sheet.map((r) => r.map(text)));
}
