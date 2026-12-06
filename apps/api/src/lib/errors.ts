export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'INVALID_CREDENTIALS'
  | 'EMAIL_TAKEN'
  | 'NOT_FOUND'
  | 'DATABASE_NOT_FOUND'
  | 'PAYLOAD_TOO_LARGE'
  | 'SCHEMA_NOT_INDEXED'
  | 'SCHEMA_SYNC_FAILED'
  | 'AI_SERVICE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

/** An error whose code and message are safe to return to the client. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const notFound = (what = 'Resource') => new AppError(404, 'NOT_FOUND', `${what} not found`);
export const unauthorized = (message = 'Authentication required') =>
  new AppError(401, 'UNAUTHORIZED', message);
