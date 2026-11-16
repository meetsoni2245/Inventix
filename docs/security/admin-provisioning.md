# Initial administrator provisioning

The PostgreSQL Docker demonstration can create its first administrator on API startup.
Set both `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD` in the ignored root
`.env` before the first `docker compose up`. Use a unique email and a strong password
(at least 12 characters). These values are passed only to the API container; they are
not logged or exposed to the browser.

After PostgreSQL migrations complete, the API creates an active global administrator
only when the email is unused. If it already exists as an active administrator, startup
does nothing. If an account with that email exists but is not an active administrator,
startup fails without changing the account. The password is hashed before storage.
Remove both bootstrap values from `.env` after the first successful startup. If they
remain, subsequent starts verify the existing admin and never reset its password.

Sign in with the configured email and password, then create the demonstration
organization through the organization onboarding API. This creates the initial Owner
membership; a global administrator does not automatically receive organization access.

The `apps/api/scripts/provision-admin.ts` command is retained for the legacy SQLite
repository and must not be used against the PostgreSQL deployment. The PostgreSQL Docker
bootstrap is the supported demonstration provisioning path.
