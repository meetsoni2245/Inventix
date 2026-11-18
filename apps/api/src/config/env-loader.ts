import fs from 'node:fs';
import dotenv from 'dotenv';
import { API_ENV_PATH, ROOT_ENV_PATH } from './database-path';

export type EnvironmentFilePaths = {
  apiEnvPath?: string;
  rootEnvPath?: string;
};

function readEnvironmentFile(filePath: string): string | undefined {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }

    throw new Error(`Unable to read environment file: ${filePath}`);
  }
}

function validateDatabaseUrlAssignment(
  contents: string,
  filePath: string,
  target: NodeJS.ProcessEnv,
  parsedValues: Record<string, string>
): void {
  for (const varName of ['DATABASE_URL', 'ADMIN_DATABASE_URL']) {
    if (target[varName] !== undefined || parsedValues[varName] !== undefined) {
      continue;
    }

    const regexCandidate = new RegExp(`^(?:export\\s+)?${varName}(?:\\s|$)`);
    const regexValid = new RegExp(`^(?:export\\s+)?${varName}\\s*(?:=|:)`);

    const malformedDeclaration = contents.split(/\r?\n/).some((line) => {
      const candidate = line.trim();
      return regexCandidate.test(candidate) && !regexValid.test(candidate);
    });

    if (malformedDeclaration) {
      throw new Error(`Malformed ${varName} assignment in environment file: ${filePath}`);
    }
  }
}

/**
 * Loads API .env values before repository .env values without replacing
 * existing variables. dotenv's parser uses the last duplicate assignment
 * within a file and ignores lines it cannot parse; parsed values are validated
 * by the consuming configuration, and empty values remain explicit overrides.
 */
export function loadEnvironmentFiles(
  target: NodeJS.ProcessEnv = process.env,
  paths: EnvironmentFilePaths = {}
): void {
  const files = [paths.apiEnvPath ?? API_ENV_PATH, paths.rootEnvPath ?? ROOT_ENV_PATH];

  for (const filePath of files) {
    const contents = readEnvironmentFile(filePath);
    if (contents === undefined) {
      continue;
    }

    const values = dotenv.parse(contents);
    validateDatabaseUrlAssignment(contents, filePath, target, values);
    for (const [key, value] of Object.entries(values)) {
      if (target[key] === undefined) {
        target[key] = value;
      }
    }
  }
}
