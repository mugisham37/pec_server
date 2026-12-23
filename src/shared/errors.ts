/** Mirrors pec_web's ApiError codes; the problem+json filter maps each to an HTTP status. */
export const ERROR_STATUS = {
  invalid: 400,
  forbidden: 403,
  'not-found': 404,
  conflict: 409,
  network: 503,
} as const;
export type ErrorCode = keyof typeof ERROR_STATUS;
export type FieldError = { field?: string; message: string };

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    detail: string,
    readonly errors?: FieldError[],
  ) {
    super(detail);
    this.name = 'AppError';
  }
}
