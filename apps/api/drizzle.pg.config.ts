import { defineConfig } from 'drizzle-kit';
import { resolve } from 'path';
import * as dotenv from 'dotenv';

dotenv.config();

const apiRoot = __dirname;
const schemaPath = resolve(apiRoot, 'src', 'db', 'schema.pg.ts');
const databaseUrl = process.env.DATABASE_URL?.trim();

if (!databaseUrl || !/^postgres(?:ql)?:\/\//i.test(databaseUrl)) {
  throw new Error(
    'PostgreSQL Drizzle configuration requires DATABASE_URL to be a PostgreSQL connection URL.'
  );
}

export default defineConfig({
  schema: schemaPath,
  out: 'apps/api/drizzle/pg',
  dialect: 'postgresql',
  dbCredentials: {
    url: databaseUrl,
  },
});
