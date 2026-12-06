import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError, notFound } from '../lib/errors.js';
import type { ErrorBody } from '../lib/http.js';

export const notFoundHandler: RequestHandler = (_req, _res, next) => next(notFound('Route'));

export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  const requestId = String(req.id ?? '');
  let status = 500;
  let code = 'INTERNAL_ERROR';
  let message = 'An unexpected error occurred';
  let details: unknown;

  if (err instanceof AppError) {
    ({ status, code, message, details } = err);
  } else if (err instanceof ZodError) {
    status = 400;
    code = 'VALIDATION_ERROR';
    message = 'Request validation failed';
    details = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  } else if (isBodyParserError(err)) {
    status = err.status;
    code = err.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR';
    message = err.status === 413 ? 'Request body too large' : 'Malformed request body';
  }

  if (status >= 500) {
    req.log.error({ err }, 'request failed');
  }
  const body: ErrorBody = { success: false, error: { code, message, requestId } };
  if (details !== undefined) body.error.details = details;
  res.status(status).json(body);
};

function isBodyParserError(err: unknown): err is { status: number; type: string } {
  return (
    typeof err === 'object' &&
    err !== null &&
    'type' in err &&
    'status' in err &&
    typeof err.status === 'number' &&
    err.status >= 400 &&
    err.status < 500
  );
}
