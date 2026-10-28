# Membership and multi-tenant authorization design

Status: implementation design based on confirmed policy and repository inspection. The schema foundation and transactional membership-service milestone do not implement organization creation, first-Owner provisioning, invitations, tenant authorization middleware, or tenant isolation for existing business data.

## 1. Verified current state

- The API uses Express, Drizzle ORM, and SQLite through `better-sqlite3`.
- The schema has global `users` and nine business tables plus additive organization, membership, location, and audit foundation tables. It has no invitation table.
- Public registration creates a global `user`; login issues a JWT. Authentication verifies its subject and reloads the user and global role from the database.
- Business routes are behind authentication but currently use globally scoped repositories. No organization or location authorization context is created.
- Runtime SQLite enables foreign keys. The migration CLI uses CWD-relative paths and does not enable foreign keys in the inspected source. No migration is executed as part of this design or first milestone.
- Existing schema and migration files contain no ownership information. Existing rows must not be assigned to a tenant by inference.
- The current SQLite prototype/demo direction is approved by D10 only for that purpose; it is not production approval and does not provide native PostgreSQL RLS.
- Existing `users` had no account-disablement state; the schema foundation adds an `is_active` account-eligibility flag with existing accounts active by default. Authentication rejects accounts unless the database value is exactly active, but no account-disablement endpoint or administrative workflow is added.

## 2. Policy status and assumptions

### Confirmed D2/D3/D4 policy

- Membership roles are `Owner`, `Manager`, and `Staff`; there is no `Viewer`.
- Only active Owners may change membership roles. Owners may invite Owner, Manager, or Staff; Managers may invite Staff only; Staff cannot invite.
- Only Owners may remove active members; Managers cannot remove members. No self-promotion is allowed. Protect the last eligible active Owner.
- A removed membership remains historical; rejoining requires a new membership row after a fresh invitation and explicit acceptance. At most one active membership exists for a given organization/user pair.
- Membership and ownership changes must be auditable. Reasons are required for removals, role changes, ownership transfers, and exceptional recovery. Invitation creation, acceptance, and revocation do not require a reason.
- Invitation acceptance requires a verified matching recipient email, an authenticated user/account creation, and explicit acceptance. Invitations are organization-bound, role-bound, single-use, and expire after seven days.
- Existing global roles `user`, `staff`, and `admin` remain unchanged and are never mapped to membership roles. Global `admin` grants no automatic tenant membership or ownership.
- Revalidate identity, account eligibility, membership, organization status, and permissions server-side. JWT role claims do not grant tenant authority. Unknown or invalid authorization state fails closed.
- Removal ends organization access but preserves identity, history, and other memberships. Rejoining requires a new invitation and explicit acceptance.
- Account disablement blocks access and invalidates session authorization. A disabled Owner retains the membership and role but has no effective access; no Owner succession or Manager promotion happens automatically.

### Provisional implementation assumptions

- Persist membership roles as the exact labels `Owner`, `Manager`, and `Staff`; persist organization status as `active` or `suspended`, membership status as `active` or `removed`, and location kind as `branch` or `warehouse`.
- An eligible active Owner is defined for this service as an active Owner membership whose account has `is_active = 1`. Disabled Owner memberships and roles are retained but do not count toward the last-eligible-Owner safeguard.
- Membership changes are denied while the organization is suspended. Self-removal is denied as a conservative default while D2 voluntary-departure policy remains open.
- Enforce uniqueness only for an active membership per organization and user.
- Invitation expiry is evaluated against server time and materialized to an `expired` state in the same transaction before creating another invitation for the same normalized email and organization.
- Provisional organization-suspension default: block new invitations, acceptance, and protected operations; preserve memberships, invitations, and audit history; continue original expiry; and do not revive expired or revoked invitations on reinstatement.
- Initial schema constraints protect valid role/status values and foreign keys. Role authority, last-owner protection, transactional audit, and tenant authorization require service-layer enforcement and are not claimed by schema alone.

### Unresolved blockers (do not silently decide)

- D1: the authorized organization creator and the basis for appointing the first Owner are unresolved. No organization creation or Owner bootstrap operation is implemented. Do not treat global `admin`, account creation, or an invitation sender as implicit authority.
- D2: voluntary membership departure/self-removal, invitation revocation authority beyond automated revocation, and recovery details remain unresolved. This milestone denies self-removal; the service uses the provisional eligible-Owner definition above.
- D5: organization-wide versus location-specific permissions and inheritance.
- D6: branch/warehouse hierarchy and shared warehouse governance.
- D13: platform support authority, exceptional recovery approval, and audit integrity/access/retention controls.
- Exact sensitive-operation permissions, recent-reauthentication freshness and mechanism, numerical rate limits, production deployment topology/security requirements, and the email-delivery provider.
- Resending the same secret token requires safe recoverable storage. Use a cryptographically random token, store a verifier hash, and retain the resend token only encrypted using an externally managed key. Key provisioning, rotation, and recovery must be settled before invitation implementation; never log plaintext tokens.
- Shared SQLite is approved for a prototype/demo only. Production workload, topology, availability, recovery, and operational evidence remain prerequisites for D10 reconsideration.

### D1 organization creation and first-Owner provisioning

**Status: unresolved; no creation operation is implemented or approved.** The exact blocker is the absence of an approved principal and authority rule for creating a tenant and appointing its first Owner. No current role, route, or workflow establishes that authority:

| Candidate model | What current evidence supports | Why it is not sufficient to implement |
| --- | --- | --- |
| Invitation-based onboarding | Approved membership-invitation policy covers inviting members into an organization. | An existing authorized Owner is needed to invite; invitations cannot establish the first Owner. Invitation persistence and routes do not exist. |
| Controlled platform-assisted creation | The repository has an operational command for changing an existing user's global role to `admin`. | Global admin is not tenant membership or ownership. D13 leaves platform-support authority, approval, and recovery controls open; the existing command does not authorize organization creation or first-Owner appointment. |
| Authenticated user self-service | Authentication reloads the account and checks `is_active`; public registration creates only a global `user`. | No approved policy says that any active account may create an organization and become its Owner. That would create new tenant authority and cannot be inferred from the existing role or account status. |
| Create an ownerless/pending organization, appoint Owner later | The schema can represent an organization with no memberships. | No pending organization state or authorized later appointment workflow exists, and an ownerless tenant conflicts with the requirement for a legitimate initial Owner. |

**Safe implementation decision:** keep organization creation unavailable. Do not add an internal creation primitive, public route, privileged admin shortcut, or default Owner assignment until D1 defines who may initiate creation, who becomes the first Owner (which may be a different person), and how that authority is established. This avoids turning an unresolved policy into an escalation path.

Once D1 is approved, the narrow internal operation should accept actor identity only from trusted server authentication or an explicitly approved platform workflow; re-read account eligibility and the approved authority server-side; validate a non-empty organization name; apply only the organization lifecycle status allowed by the approved flow (never accept caller-selected authority/status); and atomically insert the organization, exactly the approved initial Owner membership, and an audit event identifying actor, target membership, action, and outcome. The current schema supports only `active` and `suspended`; any pending/verification state requires a separately approved schema change. Use an immediate SQLite transaction so any insert or audit failure rolls back the whole bootstrap. The operation must not create locations, invitations, or business records, nor infer ownership from global roles or existing data.

Additional D1 details to settle before the operation is exposed include the evidence/verification standard for the organization and initial Owner, retry/idempotency behavior, duplicate-organization detection (including whether an authoritative business identifier exists), and who may review or recover a failed or disputed bootstrap. Do not invent these controls; until settled, the transaction contract above is design guidance only.

## 3. Lifecycle model

### Organization

| State       | Allowed behavior                                                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `active`    | Membership/invitation operations and business operations may proceed only after their authorization checks succeed.                                     |
| `suspended` | Block invitation creation/acceptance and tenant business operations. Preserve memberships, invitations, and audit history; invitation expiry continues. |

Reinstatement changes the organization state only. It does not reactivate ended memberships or expired/revoked invitations.

### Membership

| State     | Meaning and transition                                                                                                                   |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `active`  | Effective access is possible only if the account and organization are also eligible and the requested permission/scope is authorized.    |
| `removed` | Organization access is revoked; retain the row/history. Rejoin requires a new invitation, explicit acceptance, and a new membership row. |

Account disablement suspends effective access without changing the membership's role or lifecycle state. Re-enablement must not restore ended memberships or privileges that were revoked while disabled. Existing sessions must be rejected server-side after disablement; a newly accepted session is subject to fresh membership and permission checks.

Role changes are audited and transactionally checked. Only an active Owner can assign/change roles. No member may promote themselves. Removing/demoting/transferring the last eligible active Owner must be rejected atomically. If ownership eligibility cannot be determined reliably, deny governance-sensitive changes. An organization without an eligible Owner may continue only explicitly permitted routine operations; governance restrictions and recovery remain open.

### Invitation

| State      | Transition                                                                                                                                                                                          |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pending`  | Issued with immutable organization, normalized intended email, assigned role, inviter, token, and original seven-day expiry. Resend the same invitation and token without changing expiry or token. |
| `accepted` | A matching verified recipient, authenticated account, explicit acceptance, current organization eligibility, valid token, and active-membership uniqueness check all succeed in one transaction.    |
| `revoked`  | Immediate server-side invalidation; notify the intended recipient neutrally.                                                                                                                        |
| `expired`  | Derived from server time and made terminal before duplicate checks or acceptance.                                                                                                                   |

Block duplicate pending invitations for the same normalized email and organization. Expired/revoked invitations do not block new invitations. Existing active members use role-change rather than invitation flows. Disabled recipients cannot accept; their pending invitation retains its original expiry. Revoke an inviter's pending invitations when that inviter loses invitation authority, organization access, or account eligibility. When a recipient becomes active, invalidate redundant pending invitations for that organization.

Invitation details are immutable; incorrect details require revoke and reissue. Invitation lifecycle and delivery lifecycle are separate. A delivery failure never changes invitation state.

## 4. Schema and migration

### Schema foundation implemented

Additive schema:

- `users.is_active`: integer account-eligibility flag defaulting to active, used by authentication and active-Owner eligibility. Existing account state is preserved as active; no public disablement workflow is added.
- `organizations`: stable ID, name, checked `active|suspended` status, timestamps.
- `organization_memberships`: organization and user foreign keys, checked role/status, timestamps and removal time. Keep removed history and permit one active membership per `(organization_id, user_id)`.
- `locations`: organization foreign key, name, checked `branch|warehouse` kind, timestamps. No parent/warehouse link is introduced while D6 is open.
- `organization_audit_events`: organization/actor/target/action/outcome/server timestamp/reason fields needed as a base for membership and ownership auditing. The application must write events atomically with the corresponding change; schema presence alone does not provide tamper resistance.

The migration prevents a removed membership row from being reactivated; a rejoin must use a new membership row after a fresh invitation and acceptance. It does not backfill existing users or business records, create a default organization, or change current business-table ownership. No organization or membership routes are added, so the new rows cannot authorize business access.

### Transactional membership service implemented

The internal service supports lookup of the authenticated user's active membership, Owner-authorized role changes, and Owner-authorized removal of another active member. It rechecks the actor's account and membership in the database, rejects invalid/disabled actors, requires an active organization and a non-empty reason, and ignores JWT role claims. It uses a SQLite `BEGIN IMMEDIATE` transaction for authorization, Owner-count checks, mutation, and audit writes.

An eligible active Owner requires an active Owner membership and `users.is_active = 1`. Demoting/removing such a target is denied if it would leave no eligible active Owner. Disabled Owner memberships remain present and are excluded from the eligible count. Self-removal is denied pending a D2 decision. Rejected role-change/removal attempts by active members and last-Owner denials are audited; non-member and disabled-actor attempts are not written to tenant audit. Audit failures abort and roll back successful membership changes.

The service is not wired to routes and does not create organizations or first Owners. Its actor ID must come from the server-populated authenticated request identity; callers must not pass a client-supplied actor ID. No business repositories have been tenant-scoped by this milestone.

### Invitation schema proposal (later milestone)

An invitation table should include organization, normalized intended email, assigned role, inviter identity/membership, verifier hash, encrypted resend-token material, original expiry, lifecycle state, accepted recipient, and lifecycle timestamps. Add a partial unique index over pending `(organization_id, normalized_email)` and atomically expire due rows before inserting a new invitation. Add separate delivery-attempt records for retry schedule and status, not delivery columns that alter invitation lifecycle.

Use FKs that prevent accidental deletion of organizations/users/membership history. Future business tables need tenant-aware constraints and scoped repositories; a simple FK to a product or location is not proof that both belong to the same organization. No existing business table is tenant-scoped by this milestone.

### Migration controls

- Generate an additive Drizzle migration and update its journal; do not edit the prior migration or database file.
- Validate the baseline plus new migration only in an in-memory SQLite database with synthetic rows and `PRAGMA foreign_keys = ON`.
- Before any real deployment migration: resolve path differences in runtime, Drizzle CLI, and migration CLI; identify the intended DB without exposing rows/secrets; verify backup/restore; rehearse on a disposable copy; and define rollback.
- Schema creation does not enable onboarding or business access. Ownership reconciliation is a separate approved gate and must not infer tenant IDs.

## 5. Authorization boundary design

For every future tenant operation:

1. Verify credentials and reload current account state from the database.
2. Reject disabled/missing/invalid identities; do not use JWT role claims as an authorization source.
3. Treat an organization ID as a selector only. Resolve an active membership for the authenticated user and selected organization on the server.
4. Verify organization is active and enforce a permission derived from current membership role plus the approved permission policy.
5. If location-scoped, verify location belongs to the organization and the user has the applicable location grant. Do not infer location permission from a location ID.
6. Pass an immutable, explicit authorization context to service/repository functions; avoid process-global mutable tenant context.
7. Put the authorized organization/location into each read/update/delete predicate. Validate related product, supplier, order, sale, and location records in the same transaction as consequential writes.
8. Return non-enumerating not-found/forbidden behavior consistently; never include secrets or unrelated tenant data in errors, logs, caches, or AI payloads.

SQLite does not provide PostgreSQL RLS. Application authorization plus tenant-aware relational constraints are required. RLS is not implemented by this proposal.

Existing business routes remain globally scoped until each module is migrated and tested. Do not describe these milestones as tenant isolation.

## 6. Endpoint and permission matrix (target, not implemented)

| Operation                                              | Permission rule                                                                                                                                                                               |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create organization / appoint first Owner              | D1 remains unresolved. Do not expose a creation path until the authorized creator, first-Owner appointment basis, and verification standard are approved; global admin is not tenant authority. |
| List/read organization members                         | Requires valid active membership; detail policy and fields remain open.                                                                                                                       |
| Invite member                                          | Active Owner may assign Owner/Manager/Staff; active Manager may assign Staff only; Staff cannot invite.                                                                                       |
| Resend invitation                                      | Preserve same pending invitation token and expiry; inviter must remain authorized; delivery rate limits apply.                                                                                |
| Accept invitation                                      | Authenticated, verified email must match normalized intended address; explicit acceptance; active organization; pending/unexpired token; transactional checks.                                |
| Revoke invitation                                      | Immediate server-side revocation; exact actor authority remains open. Automated revocation after inviter eligibility loss is required.                                                        |
| Change membership role                                 | Active Owner only; reject self-promotion; protect last eligible active Owner; require reason; audit atomically.                                                                               |
| Remove active member | Owner only; Managers cannot remove; preserve history; require reason; protect last eligible active Owner; audit atomically. Self-removal is denied provisionally pending D2 policy. |
| Transfer ownership                                     | Explicit appointment; recent reauthentication/stronger check; reason and audit required; exact target eligibility and concurrency policy to be specified.                                     |
| Platform-assisted recovery                             | Approved in principle, but authority and approvals are open; no unrestricted recovery backdoor.                                                                                               |
| Business resource read/write/delete, report/export, AI | Requires current membership, operation permission, tenant-scoped repository query, related-record validation, and applicable location permission. Detailed operation assignments remain open. |

Operational role permissions, sensitive reporting, location permissions, and endpoint-level details are not finalized. Do not infer them from role names.

## 7. Audit, notification, and rate-limit design

### Audit

Record membership creation/acceptance, role change, removal, ownership transfer, and exceptional recovery with actor, organization, target, action, outcome, and server timestamp. Require a reason for removal, role change, ownership transfer, and exceptional recovery; invitation creation/acceptance/revocation require no reason. Write audit and state mutation in the same transaction. Preserve audit history and avoid secrets or unnecessary private payloads. Define integrity, access, retention, export, and platform-event policy under D13 before production.

### Notification delivery

- In-app and email notices; mandatory security notices cannot be disabled, routine notices may be customizable.
- Deliver invitations only to the intended recipient. Future notification mail uses verified account email; invitation remains bound to its original intended address.
- Email changes require verification. Revoke notice is neutral. Permanent delivery failure notifies inviter; temporary failures use bounded retry with backoff.
- Keep delivery attempts/status separate from invitation state. Resend cooldowns and retries do not extend expiry or change token.

### Rate limiting

Rate-limit invitation creation/resend by inviter, organization, normalized recipient, and delivery destination; creation and resend use distinct limits. A block affects only its scope and cannot be manually overridden. Numerical thresholds and shared/distributed limiter storage remain configuration/deployment decisions; do not ship arbitrary constants or an in-memory-only production limiter.

## 8. Tenant isolation threat model

| Threat                                             | Required control                                                                                                                       |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Forged organization/location selector              | Resolve current membership and permissions server-side on every request.                                                               |
| Cross-tenant guessed object ID                     | Scope repository predicates and related-record checks to authorized tenant; avoid existence disclosure.                                |
| Stale JWT role or membership                       | Re-read account, membership, organization, and permissions; deny disabled/revoked state.                                               |
| Manager/Staff privilege elevation                  | Owner-only role assignment and invitation constraints enforced in transactional services, not UI.                                      |
| Last Owner race                                    | Serialize/check/modify within a SQLite write transaction; verify behavior under concurrent attempts.                                   |
| Invitation replay, wrong recipient, or token theft | One-use random token, verifier hash, encrypted resend material, recipient verification, expiry/revocation, rate limits, no token logs. |
| Cross-tenant relation substitution                 | Composite tenant-aware constraints where possible plus same-transaction application validation.                                        |
| AI/cache/export leakage                            | Authorize source reads and result retrieval; scope payloads, cache keys, artifacts, and jobs. Not implemented now.                     |
| Global admin bypass                                | Preserve actual global semantics but require explicit tenant membership for tenant data; audit any approved platform support path.     |
| Legacy data misattribution                         | No default tenant/backfill; reconcile from authoritative evidence and quarantine ambiguity.                                            |

## 9. Test plan and implementation sequence

### Completed milestone checks

- Apply the baseline and additive migrations only to in-memory SQLite with synthetic IDs.
- Verify valid role/status constraints, foreign keys, one active membership per organization/user, multiple organizations per user, removed-member history, Owner permissions and constraints, disabled actors, cross-organization identifiers, competing writes, and audit rollback.
- Typecheck the API and focused tests. Do not run seed/provisioning or migrations against repository database files.

### Subsequent implementation gates

1. Resolve first-Owner provisioning (D1) and voluntary departure/self-removal (D2) before exposing organization/member routes.
2. Add a controlled account-disablement workflow and decide audit/reauthentication policy; current middleware rejects disabled accounts but no disablement operation exists.
3. Implement invitation schema, token encryption/key operations, lifecycle, transactional duplicate/acceptance/revocation rules, rate limiting, delivery, and retries.
4. Add routes only after first-owner provisioning, endpoint permissions, audit, recovery, and delivery contracts are approved.
5. Scope every business repository/domain and related-resource write; migrate only records with approved ownership mappings.
6. Isolate AI inputs and outputs, caches/artifacts, and test cross-tenant behavior.
7. Reassess D10 with workload, deployment, backup/restore, availability, and operational evidence before production use.

### Required future regression coverage

Cover unauthorized and cross-organization reads/writes, role boundaries, self-promotion, last-Owner race, invite role rules, duplicate and concurrent invitations/acceptance, wrong recipient/organization, expired/revoked/reused tokens, inviter authority loss, disabled accounts, suspended organizations, session invalidation, audit atomicity, rate limits, retry behavior, tenant-safe related IDs, AI isolation, and migration/FK correctness. Use isolated synthetic fixtures only; mocked policy helpers alone are insufficient.
