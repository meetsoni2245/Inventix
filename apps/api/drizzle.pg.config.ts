import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';
import { loadEnvironmentFiles } from './src/config/env-loader';
import { API_PG_SCHEMA_PATH, DRIZZLE_PG_MIGRATIONS_PATH } from './src/config/database-path';
import { buildSslConfig } from './src/db/postgres';

dotenv.config();
loadEnvironmentFiles();

const sqlHost = process.env.SQL_HOST?.trim();
const sqlDbName = process.env.SQL_DB_NAME?.trim();
const sqlAdminUser = process.env.SQL_ADMIN_USER?.trim();
const sqlAdminPassword = process.env.SQL_ADMIN_PASSWORD?.trim();
const databaseUrl = process.env.DATABASE_URL?.trim();

const hasCloudSqlAdmin = Boolean(sqlHost && sqlDbName && sqlAdminUser && sqlAdminPassword);
const hasDatabaseUrl = Boolean(databaseUrl && /^postgres(?:ql)?:\/\//i.test(databaseUrl));

if (!hasCloudSqlAdmin && !hasDatabaseUrl) {
  throw new Error(
    'PostgreSQL Drizzle configuration requires Cloud SQL admin variables (SQL_HOST, SQL_DB_NAME, SQL_ADMIN_USER, SQL_ADMIN_PASSWORD) or a PostgreSQL DATABASE_URL.'
  );
}

export default defineConfig({
  schema: API_PG_SCHEMA_PATH,
  out: DRIZZLE_PG_MIGRATIONS_PATH,
  dialect: 'postgresql',
  dbCredentials: hasCloudSqlAdmin
    ? {
        host: sqlHost!,
        user: sqlAdminUser!,
        password: sqlAdminPassword!,
        database: sqlDbName!,
        ssl: buildSslConfig(sqlHost),
      }
    : {
        url: databaseUrl!,
      },
});
