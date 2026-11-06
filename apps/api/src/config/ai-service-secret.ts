import { readFileSync } from 'node:fs';

const MINIMUM_SECRET_BYTES = 32;

export function resolveAiServiceSecret(
  secret: string | undefined,
  secretFile: string | undefined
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
      value = readFileSync(secretFile, 'utf8').replace(/\r?\n$/, '');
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
