import { defineConfig } from 'drizzle-kit';
import {
  API_SCHEMA_PATH,
  DRIZZLE_OUTPUT_PATH,
  resolveDatabasePath,
} from './src/config/database-path';
import { loadEnvironmentFiles } from './src/config/env-loader';

loadEnvironmentFiles();

export default defineConfig({
  schema: API_SCHEMA_PATH,
  out: DRIZZLE_OUTPUT_PATH,
  dialect: 'sqlite',
  dbCredentials: {
    url: resolveDatabasePath(process.env.DATABASE_URL),
  },
});
