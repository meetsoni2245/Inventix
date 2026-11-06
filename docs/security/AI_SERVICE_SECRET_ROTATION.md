# Express-to-AI service secret operations

The API and AI service share one dedicated HMAC key through a read-only Compose
secret mount. It is not the user-login `JWT_SECRET`, is not mounted into the
frontend, and is never placed in container environment values. Express signs
with the active `AI_SERVICE_JWT_SECRET_FILE`; FastAPI verifies with that active
key and, only while the rotation overlay is enabled, one explicitly mounted
previous key. Both keys must be at least 32 bytes and different.

## Initial provisioning

Create a secret file outside version control with restrictive permissions.
For example, from a Unix-like shell:

```sh
mkdir -p secrets
umask 077
openssl rand -hex 48 > secrets/ai-service-jwt-secret
```

Set `AI_SERVICE_JWT_SECRET_FILE` in the root `.env` to that file path. Keep
`JWT_SECRET` separately provisioned. The API rejects a service key equal to
`JWT_SECRET`; FastAPI and Compose fail closed when service-key configuration is
missing or invalid. Compose mounts the key only into `api` and `ai-service`.

## Rotation sequence

Assume `old-key` is currently active. Prepare a new, distinct, high-entropy
secret file, retaining the old file temporarily:

1. Change `AI_SERVICE_JWT_SECRET_FILE` to the new file and set
   `AI_SERVICE_JWT_PREVIOUS_SECRET_FILE` to the old file path in the deployment
   environment. Do not put either key value in `.env`.
2. Recreate **only FastAPI** with the rotation overlay first:

   ```sh
   docker compose -f compose.yaml -f compose.rotation.yaml up -d --force-recreate ai-service
   ```

   FastAPI now accepts the new active key and the explicitly mounted old key.
   The still-running API continues to sign with its already-mounted old key.
3. Recreate Express with the same Compose files:

   ```sh
   docker compose -f compose.yaml -f compose.rotation.yaml up -d --force-recreate api
   ```

   New service tokens are signed only with the new active key. The previous
   key is verification-only; the Express signer has no previous-key option.
4. After the old API instance is stopped and at least 65 seconds have elapsed
   (the 60-second token limit plus the verifier's five-second clock-skew
   allowance), remove `AI_SERVICE_JWT_PREVIOUS_SECRET_FILE` from the deployment
   environment and recreate FastAPI **without** the rotation overlay:

   ```sh
   docker compose -f compose.yaml up -d --force-recreate ai-service
   ```

   FastAPI no longer mounts or accepts the old key. Securely remove the old
   secret file once no deployment or rollback procedure needs it.
5. Confirm health checks and the Compose smoke test before considering the
   rotation complete.

Do not roll Express back to the old key while it is configured as FastAPI's
previous verification key. If rollback is necessary, stop Express, restore
`AI_SERVICE_JWT_SECRET_FILE` to the old file, restore FastAPI to the old key as
its **active** key with no previous key configured, then restart Express with
that active key. This preserves the rule that a previous key is never used to
issue tokens.

## Deployment smoke test

Run the disposable, real-container verification from the repository root:

```sh
node scripts/security/compose-ai-service-smoke.mjs
```

It builds and starts the Compose API and AI services under a unique project,
uses temporary secret files and a migrated SQLite fixture under the OS temp
directory, and removes only those generated resources when complete. It does
not mount or write the repository's database directory. Docker and the API's
installed Node dependencies are required.
