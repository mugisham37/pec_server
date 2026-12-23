import { STATUS_CODES } from 'node:http';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { AppError, ERROR_STATUS, type ErrorCode, type FieldError } from './errors.js';

export type Problem = {
  type: string;
  title: string;
  status: number;
  detail: string;
  code: ErrorCode;
  errors?: FieldError[];
};

/** Postgres SQLSTATEs that are the caller's conflict: unique, FK, check, exclusion, trigger RAISE. */
const DB_CONFLICT: Record<string, string> = {
  '23505': 'That record already exists.',
  '23503': 'A related record is missing or still in use.',
  '23514': 'The change breaks a data rule.',
  '23P01': 'The change overlaps an existing record.',
  P0001: 'The change breaks a ledger or record rule.',
};

function sqlState(error: unknown): string | undefined {
  for (let e = error as { code?: unknown; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    if (typeof e.code === 'string' && e.code in DB_CONFLICT) return e.code;
  }
  return undefined;
}

function codeFor(status: number): ErrorCode {
  if (status === 401 || status === 403) return 'forbidden';
  if (status === 404) return 'not-found';
  if (status === 409 || status === 412) return 'conflict';
  if (status === 429 || status >= 500) return 'network';
  return 'invalid';
}

export function toProblem(exception: unknown): Problem {
  let status = 500;
  let code: ErrorCode = 'network';
  let detail = 'Something went wrong.';
  let errors: FieldError[] | undefined;
  const state = sqlState(exception);

  if (exception instanceof AppError) {
    ({ code, errors } = exception);
    status = ERROR_STATUS[code];
    detail = exception.message;
  } else if (exception instanceof HttpException) {
    status = exception.getStatus();
    const body = exception.getResponse();
    // @nestjs/idempotency answers 422 for a key reused with another request; our API says 409.
    if ((body as { code?: unknown }).code === 'IDEMPOTENCY_KEY_REUSED') status = 409;
    code = codeFor(status);
    const message = typeof body === 'string' ? body : (body as { message?: unknown }).message;
    if (Array.isArray(message)) {
      // validation pipe: "path: message"
      errors = message.map((m: string) => {
        const match = /^([\w.]+): (.*)$/.exec(m);
        return match ? { field: match[1], message: match[2] } : { message: m };
      });
      detail = 'Check the highlighted fields.';
    } else detail = typeof message === 'string' ? message : exception.message;
  } else if (state) {
    status = 409;
    code = 'conflict';
    detail = DB_CONFLICT[state];
  }

  return { type: 'about:blank', title: STATUS_CODES[status] ?? 'Error', status, detail, code, ...(errors && { errors }) };
}

@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('Problem');

  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const problem = toProblem(exception);
    if (problem.status >= 500) this.logger.error(exception instanceof Error ? exception.stack : String(exception));
    const { httpAdapter } = this.adapterHost;
    const res = host.switchToHttp().getResponse();
    if (httpAdapter.isHeadersSent(res)) return void httpAdapter.end(res);
    httpAdapter.setHeader(res, 'content-type', 'application/problem+json; charset=utf-8');
    httpAdapter.reply(res, JSON.stringify(problem), problem.status);
  }
}
