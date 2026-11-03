export class AppError extends Error {
  constructor(
    message: string,
    public statusCode: number = 500
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export class NotFoundError extends AppError {
  constructor(message: string = 'Resource not found') {
    super(message, 404);
    this.name = 'NotFoundError';
  }
}

export class ForbiddenError extends AppError {
  constructor(message: string = 'Forbidden') {
    super(message, 403);
    this.name = 'ForbiddenError';
  }
}

export class UnauthorizedError extends AppError {
  constructor(message: string = 'Authentication required') {
    super(message, 401);
    this.name = 'UnauthorizedError';
  }
}

export class ConflictError extends AppError {
  constructor(message: string = 'Resource conflict') {
    super(message, 409);
    this.name = 'ConflictError';
  }
}

export class BadRequestError extends AppError {
  constructor(message: string = 'Bad request') {
    super(message, 400);
    this.name = 'BadRequestError';
  }
}

export function isProductColumnConflict(
  message: string,
  targetColumn: 'sku' | 'barcode'
): boolean {
  // Modern SQLite format: "UNIQUE constraint failed: [table.]column[, ...]"
  const uniqueMatch = /UNIQUE constraint failed:\s*(.+)$/i.exec(message);
  if (uniqueMatch) {
    const rawColumns = uniqueMatch[1];
    const entries = rawColumns
      .split(',')
      .map((s) => s.trim().replace(/[`"'[\]]/g, '').toLowerCase());
    for (const entry of entries) {
      const dotIndex = entry.lastIndexOf('.');
      if (dotIndex !== -1) {
        const table = entry.slice(0, dotIndex);
        const column = entry.slice(dotIndex + 1);
        if (table === 'products' && column === targetColumn) {
          return true;
        }
      }
    }
    return false;
  }

  // Legacy SQLite format: "column [table.]column_name is not unique"
  const legacyMatch = /column\s+([^\s]+)\s+is not unique/i.exec(message);
  if (legacyMatch) {
    const entry = legacyMatch[1].trim().replace(/[`"'[\]]/g, '').toLowerCase();
    const dotIndex = entry.lastIndexOf('.');
    if (dotIndex !== -1) {
      const table = entry.slice(0, dotIndex);
      const column = entry.slice(dotIndex + 1);
      return table === 'products' && column === targetColumn;
    }
    return false;
  }

  return false;
}

export function isSqliteForeignKeyError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  const code = (error as Record<string, unknown>).code;
  return typeof code === 'string' && code === 'SQLITE_CONSTRAINT_FOREIGNKEY';
}
export function isSqliteConstraintError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }

  const code = error.code;

  return typeof code === 'string' && /^SQLITE_CONSTRAINT(?:_|$)/.test(code);
}
