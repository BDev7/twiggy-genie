/**
 * One error type for every business-rule failure. REST maps `status` to HTTP,
 * MCP turns it into an `isError` tool result with the same code and message,
 * so the agent (ours or Claude's) gets an actionable reason either way.
 */
export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'EMAIL_TAKEN'
  | 'INVALID_CREDENTIALS'
  | 'NOT_FOUND'
  | 'RESTAURANT_CLOSED'
  | 'OUT_OF_DELIVERY_AREA'
  | 'DIET_VIOLATION'
  | 'ALLERGEN_VIOLATION'
  | 'CART_RESTAURANT_CONFLICT'
  | 'CART_EMPTY'
  | 'QUANTITY_LIMIT'
  | 'CONFIRMATION_INVALID'
  | 'CONFIRMATION_EXPIRED'
  | 'CONFIRMATION_USED'
  | 'CART_CHANGED'
  | 'EXTRA_CONFIRMATION_REQUIRED'
  | 'CANNOT_CANCEL';

const STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  EMAIL_TAKEN: 409,
  INVALID_CREDENTIALS: 401,
  NOT_FOUND: 404,
  RESTAURANT_CLOSED: 409,
  OUT_OF_DELIVERY_AREA: 409,
  DIET_VIOLATION: 422,
  ALLERGEN_VIOLATION: 422,
  CART_RESTAURANT_CONFLICT: 409,
  CART_EMPTY: 409,
  QUANTITY_LIMIT: 422,
  CONFIRMATION_INVALID: 403,
  CONFIRMATION_EXPIRED: 410,
  CONFIRMATION_USED: 409,
  CART_CHANGED: 409,
  EXTRA_CONFIRMATION_REQUIRED: 428,
  CANNOT_CANCEL: 409,
};

export class CommerceError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.status = STATUS[code];
  }

  toJSON() {
    return { error: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) };
  }
}
