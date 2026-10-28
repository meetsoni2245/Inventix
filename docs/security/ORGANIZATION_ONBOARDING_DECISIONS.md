# Organization Onboarding Decisions

**Status:** Decision package; options and recommendations below are proposals, not approved policy.  
**Current decision:** No organization-creation or first-Owner provisioning operation is authorized or implemented.

## Decision required

Before implementation, the project owner must decide:

1. Who may request and who may authorize organization creation?
2. Who is eligible to become its initial Owner, and can creator and initial Owner be different people?
3. What evidence verifies the organization and the proposed initial Owner?
4. What prevents duplicate organization creation, and which identifier is authoritative for detecting duplicates?
5. What approvals, audit events, separation of duties, and recovery are required?

The existing schema permits an organization with no membership and has no cross-table constraint requiring an Owner. No API route or service currently creates organizations or first Owners. Membership roles are `Owner`, `Manager`, and `Staff`; global roles `user`, `staff`, and `admin` are separate and must not be silently mapped. See [`ORGANIZATION_MODEL.md`](../architecture/ORGANIZATION_MODEL.md), [`AUTHORIZATION_MATRIX.md`](../architecture/AUTHORIZATION_MATRIX.md), and [`MEMBERSHIP_AUTHORIZATION_DESIGN.md`](../architecture/MEMBERSHIP_AUTHORIZATION_DESIGN.md).

## Current evidence

- Public registration creates a global `user` only; it does not create an organization or membership: [`auth/service.ts`](../../apps/api/src/modules/auth/service.ts#L9-L30).
- Authentication reloads the current account and checks active status. It does not prove organization ownership: [`authentication.ts`](../../apps/api/src/middleware/authentication.ts#L44-L61).
- The global admin-provisioning command changes an existing account's global role to `admin` after requiring an email, confirmed account ID, and explicit command flag: [`provision-admin.ts`](../../apps/api/scripts/provision-admin.ts#L25-L74). That command grants no tenant membership or Owner authority.
- The organization/membership foundation has organization and membership entities, but no onboarding route. An organization row can exist without an Owner; see [`schema.ts`](../../apps/api/src/db/schema.ts#L35-L103).
- Approved D4 policy says global admin grants no automatic tenant membership/ownership. D13 platform-support authority, exceptional recovery, and audit controls remain open.
- Existing tests exercise explicit synthetic organization and membership insertion, but do not approve or implement production bootstrap authority: [`tenancy-schema.test.ts`](../../apps/api/src/db/tenancy-schema.test.ts#L20-L55).

## Options

| Option                                                 | Authority and trust model                                                                                                                                                                                              | Security, abuse, and identity verification                                                                                                                                                                                                 | Duplicate handling, transactionality, audit, recovery                                                                                                                                                                                                                                                 | Operations and global-role compatibility                                                                                                                                                                               |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Authorized platform-assisted provisioning**       | A separately authorized platform operator creates the organization and appoints the first Owner. This is not the same as global `admin`; its authority and operator identity must be explicitly defined.               | Lower public abuse exposure if operator access and independent organization/Owner verification are approved. Without D13 controls or a verification standard, “platform-assisted” is only a label and may become an undocumented backdoor. | Can be implemented as one immediate transaction: organization, exactly one approved initial Owner membership, and audit event. Needs a stable request/idempotency key and verified duplicate criteria. Rollback can prevent partial local writes; recovery from disputes requires explicit authority. | Higher operational burden and possible onboarding delay. Preserves global roles if platform authority is separate; must not repurpose `admin` implicitly. D13 currently blocks approval of the authority and controls. |
| **B. Verified self-service creation with first Owner** | An authenticated user submits a creation request; a policy explicitly authorizes that verified identity to become the first Owner (or authorizes a distinct initial Owner). Active account status alone is not enough. | Requires product-approved organization verification and proof of control/identity. Without it, attackers can create fraudulent tenants or claim another business. Verification requirements, abuse controls, and disputes are unresolved.  | Can be transactionally atomic once the policy and verification result are authoritative. Idempotency and duplicate identity need defined business identifiers and recovery. Audit must record applicant, approved first Owner, evidence reference, and decision without sensitive payload.            | Lower routine operator burden but higher fraud/support burden, with verification workflow cost. Compatible with global roles only if membership Owner is granted explicitly and global role remains unchanged.         |
| **C. Invitation-based onboarding**                     | An existing authorized Owner invites a recipient to an organization with a role.                                                                                                                                       | Fits approved membership policy: active Owners may invite any role; Managers may invite Staff only; Staff cannot invite. Recipient verification and acceptance are specified in the membership design.                                     | Invitation acceptance can be atomic with membership creation and audit once invitation storage exists. It does not establish the organization's first Owner: an already-authorized Owner must exist.                                                                                                  | Appropriate for subsequent members, not bootstrap. Invitation schema, token storage/delivery, rate limits, and routes are not implemented. No global role mapping is needed.                                           |
| **D. Request-only intake, no tenant creation**         | An authenticated or public user submits an onboarding request for later review; submission creates no organization, membership, or business access.                                                                    | Does not grant tenant privilege by itself. Still needs anti-abuse, privacy, retention, and reviewer-access policy if the product chooses to collect requests.                                                                              | Can record a request without tenant creation; idempotency and audit are simpler but still need a data-retention decision. Failed requests cannot create ownerless tenants if persistence is kept outside tenant tables.                                                                               | Lowest privilege option while D1 is unresolved, but no completed onboarding. Whether such an intake is desired is a product decision; not implemented here.                                                            |

## Proposed recommendation (not approved)

**Do not implement tenant creation yet.** D1 lacks an approved principal, appointment basis, and verification standard. The current safest behavior is to keep organization creation unavailable and leave authenticated accounts without an organization until a reviewed onboarding policy exists.

For the eventual first production workflow, **Option A (platform-assisted provisioning) is a conditional proposal**, not an approval: it can provide a narrow trust boundary if (and only if) the project explicitly grants a distinct platform provisioning authority, defines independent verification and separation of duties, and approves D13 audit/recovery controls. Do not treat `global admin` or the existing `db:provision-admin` command as that authority. If the organization requires self-service, Option B may be preferable for scale, but only after verification, abuse, duplicate, dispute, and recovery policies are settled. Option C should be used only to add members after the first Owner exists.

Option D may be considered as a low-privilege intake while decisions are pending, but collecting requests is not required by current approved product policy and should not be added without privacy/retention approval.

## Minimum decisions before implementation

### Authority and eligibility

- Name the principal allowed to initiate/approve creation (including whether a platform role exists and how it is granted/revoked).
- Define initial Owner eligibility, whether creator and Owner can differ, and an explicit no-self-promotion rule.
- Specify the trust/verification source for both organization identity and the initial Owner's relationship to it.
- Decide if approval requires distinct requester and approver; do not invent two-person approval if not approved.

### Integrity and lifecycle

- Decide duplicate-organization identifier and behavior when evidence is ambiguous.
- Define retry/idempotency semantics to avoid accidental duplicate organizations or Owner memberships.
- Decide whether initial organization state may be only `active`/`suspended` or requires a separately designed pending/verification state; current schema has no pending state.
- Define behavior for disabled initial Owner, owner removal, disputed ownership, account recovery, and organization closure/suspension.

### Audit, security, and operations

- Approve D13 event coverage, event integrity, access, retention, and platform audit policy.
- Determine what evidence reference is retained and how to avoid storing unnecessary sensitive documents/PII.
- Define operator authentication/authorization, credential protection, separation of duties if needed, rate/abuse handling, and incident response.
- Decide supported deployment topology and database path/runbook before creating real organizations in a persistent database.

## Required implementation contract after approval

The approved service should be internal first and remain unrouted until the onboarding/API contract and permission policy are approved. It should:

1. Accept actor identity only from verified server authentication or the explicitly approved platform operation; ignore client actor IDs and role claims.
2. Re-read actor account eligibility and approved authority from trusted server-side state.
3. Validate organization name and any approved verification/idempotency reference. Never accept a caller-selected membership role or status that bypasses policy.
4. Create exactly one organization and exactly the approved initial active `Owner` membership in one `BEGIN IMMEDIATE` transaction.
5. Insert the corresponding audit event in the same transaction; any write or audit error rolls back the organization and membership.
6. Reject ambiguous, duplicate, disabled, malformed, or unauthorized cases without a success-shaped fallback.
7. Preserve membership history and global role values; do not create locations or attach existing business records.
8. Add in-memory tests for unauthorized actor, missing/disabled actor, wrong global role assumptions, duplicate/retry, invalid input/status, unique-membership failure, injected audit failure/rollback, and competing bootstrap requests.
9. Keep the operation unavailable to public clients until its route authorization, identity verification, response contract, abuse controls, and recovery policy are approved.

This is a proposed acceptance contract; it is not current behavior or approval to build the operation.

## Related decision package

- [Legacy Data Ownership Assessment](./LEGACY_DATA_OWNERSHIP_ASSESSMENT.md)
- [Tenant Migration Safety Gate](./TENANT_MIGRATION_SAFETY_GATE.md)
- [Tenant Isolation Readiness Audit](./TENANT_ISOLATION_AUDIT.md)
