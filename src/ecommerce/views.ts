/** A row as the API shows it: no tenancy, undo snapshot or encrypted columns. */
export function view<T extends Record<string, unknown>>(row: T) {
  const { companyId: _c, undo: _u, phoneEnc: _p, phoneBidx: _b, ...rest } = row;
  return rest as Omit<T, 'companyId' | 'undo' | 'phoneEnc' | 'phoneBidx'>;
}
