import { readFileSync } from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './database-path';

const MINIMUM_SECRET_BYTES = 32;

/**
 * Resolve the AI service signing secret.
 *
 * - If both `secret` and `secretFile` are provided, an error is thrown.
 * - If neither is provided, `undefined` is returned.
 * - Relative secret file paths are resolved against the repository root.
 * - Absolute paths (including Docker secret mounts) are preserved.
 * - The file is read as UTF-8 and trailing newline characters are stripped.
 * - The secret must contain at least 32 bytes and must not be empty.
 */
export function resolveAiServiceSecret(
  secret: string | undefined,
  secretFile: string | undefined,
): string | undefined {
  if (secret !== undefined && secretFile !== undefined) {
    throw new Error('Configure only one AI service signing secret source');
  }

  if (secret === undefined && secretFile === undefined) {
    return undefined;
  }

  let value: string;

  if (secretFile !== undefined) {
    try {
      const resolvedPath = path.isAbsolute(secretFile)
        ? secretFile
        : path.resolve(REPO_ROOT, secretFile);

      value = readFileSync(resolvedPath, 'utf8').replace(/\r?\n$/, '');
    } catch {
      throw new Error('Unable to read AI service signing secret');
    }
  } else if (secret !== undefined) {
    value = secret;
  } else {
    return undefined;
  }

  if (Buffer.byteLength(value, 'utf8') < MINIMUM_SECRET_BYTES || !value.trim()) {
    throw new Error('AI service signing secret must contain at least 32 bytes');
  }

  return value;
}
