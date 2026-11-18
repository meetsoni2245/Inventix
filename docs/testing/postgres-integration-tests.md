# PostgreSQL integration tests

The API keeps its existing SQLite unit/integration tests. PostgreSQL-backed tests
run separately against a dedicated database named `inventix_test`; they never
fall back to `DATABASE_URL`, `inventix`, or `inventix_dev`.

## 1. Create a restricted test role and database

Run the following as a PostgreSQL administrator on the PostgreSQL test server.
Choose a unique password and store it in your local environment, not in Git.

```sql
CREATE ROLE inventix_test_user
  LOGIN
  NOSUPERUSER
  NOCREATEDB
  NOCREATEROLE
  NOREPLICATION
  NOBYPASSRLS
  PASSWORD 'replace-with-a-local-test-password';

CREATE DATABASE inventix_test OWNER inventix_test_user;
```

If the role or database already exists, inspect it rather than dropping or
recreating it. Do not point this role at the normal `inventix` or `inventix_dev`
databases. The test guard verifies both the database name and role name, and also rejects
privileged roles or privileged role memberships when it connects. The role owns
the test database so it can apply schema migrations, but it has no cluster-wide
administrative attributes.

## 2. Configure the test connection

Set `INVENTIX_TEST_DATABASE_URL` in the shell that will run the tests. The
password portion must be URL-encoded if it contains reserved URL characters.
For a local PostgreSQL server exposed on port `5433`, the shape is:

```powershell
$env:INVENTIX_TEST_DATABASE_URL = "postgresql://inventix_test_user:<url-encoded-password>@127.0.0.1:5433/inventix_test"
```

Do not put a real password in this documentation, source control, or a shared
`.env.example` file.

## 3. Run tests

From the repository root:

```powershell
npm run test:pg --workspace=apps/api
```

The command first applies the checked-in PostgreSQL migrations to `inventix_test`,
then runs the real PostgreSQL sales-service integration tests serially. The
migration command is separately available as:

```powershell
npm run db:migrate:test:pg --workspace=apps/api
```

Clear the temporary shell variable when finished:

```powershell
Remove-Item Env:INVENTIX_TEST_DATABASE_URL -ErrorAction SilentlyContinue
```

## Safety and coverage boundaries

- The PostgreSQL test client requires `INVENTIX_TEST_DATABASE_URL`; it does not
  use or inherit the application's `DATABASE_URL` as a fallback.
- The URL must target database `inventix_test` and role `inventix_test_user`.
  The server-side identity check also rejects superuser, database-creation,
  role-creation, replication, and `BYPASSRLS` privileges, directly or through
  role membership. PostgreSQL commonly grants `CONNECT` to `PUBLIC` by default;
  this guard ensures this test tooling targets only `inventix_test`, but it does
  not change server-wide connection ACLs. Use a separate PostgreSQL cluster if
  server-enforced isolation from other databases is required.
- The current PostgreSQL integration suite exercises the real sales service,
  organization-scoped product access, inventory updates, sale rows, stock events,
  insufficient-stock handling, and checkout idempotency.
- Existing route tests that mock services remain unit tests. They are not
  represented as real database integration coverage.
- SQLite tests, SQLite migration/import utilities, and existing database files
  are retained. They should only be retired after equivalent PostgreSQL
  coverage and a verified data-migration plan exist.
