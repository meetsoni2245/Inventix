# Initial administrator provisioning

Public registration creates a `user` account and cannot assign an administrative role. There is no public admin-registration route and no built-in admin credential.

1. Register the intended operator's account through the normal registration flow and verify their identity through the organization's approved out-of-band process.
2. Obtain and independently verify the account's stable user ID. Run the command from a trusted operator environment with access to the intended API database:

   ```text
   npm run db:provision-admin --workspace=apps/api -- operator@example.com <confirmed-account-id> --confirm
   ```

3. The command requires exactly one case-insensitive email match, the matching account ID, and the explicit `--confirm` flag. It refuses ambiguous matches and mismatched IDs. It changes only that account's role, never its password, and prints a structured `admin_account_provisioned` event containing the account ID, email, and timestamp.
4. Retain the command output in the organization's access-controlled operational audit logs. Do not put passwords or JWT secrets on the command line or in the audit record.

The command is an operational privilege boundary: only trusted operators with access to the database and deployment environment should be able to invoke it. Configure a production `JWT_SECRET` of at least 32 characters before running administrative API operations.

The API deliberately does not delete administrator accounts, including the final administrator, to prevent accidental lockout. Administrator removal or demotion needs a separate controlled procedure that verifies another usable administrator exists; it is not exposed through normal profile updates or deletion endpoints.
