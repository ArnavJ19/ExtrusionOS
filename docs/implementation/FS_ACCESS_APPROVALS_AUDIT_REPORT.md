# Access, Approvals, and Audit

Roadmap scope from `FABLE_SUGEGSTIONS.md`. This record covers the designated `.worktrees/codex-v1` checkout and an isolated local Supabase project with synthetic identities.

| FS | Work in this checkout | Remaining acceptance or scope |
| --- | --- | --- |
| FS-06 | Existing staff and invitation lifecycle connected to actual device lists, immediate old-session denial, authenticator reset, and signed quarterly snapshots. Invitation creation and its audit share a transaction. Default roles govern assignments. | Verify production sign-in and invitation delivery against the configured Auth and mail providers. |
| FS-42 | Replayed the existing structural delete guards, receipt reversal, and append-only ledgers. Record history also has immutable evidence rows. | Production release acceptance. |
| FS-43 | Extended the executable PostgreSQL permission matrix for staff administration, authority, audit, history, and privacy. Existing FS CI runs the native matrix. The separate acceptance script signs into Supabase and exercises its Data API and Storage. | Complete coverage of every existing relation, RPC, and bucket. |
| FS-51 | Staff MFA for owners, admins, and accounts, a 24-hour maximum session age, an eight-hour refresh-inactivity limit, sign-in history, request origin checks, rate limits, bucket constraints, weekly dependency checks, and an incident runbook. | Hosted leaked-password protection, production Auth and rate-limit settings, external security assessment, and physical device acceptance. |
| FS-75 | Amount bands, two distinct approvers, temporary delegation, and monthly records connected to quotations, low-margin review and exceptions, expenses, purchase-order issue, and credit-limit overrides. Existing workflow permissions still apply. | Connect standalone discounts, stock adjustments, write-offs, payments, concessions, and price overrides. |
| FS-79 | Shared History panel uses the existing audit stream. It checks the source row's RLS before displaying an event and limits protected fields to privileged staff. The panel is attached to the main commercial records, shared operational details, stock balances, and maintenance breakdowns. | Extend to remaining bespoke detail pages. Historical entries contain the fields originally captured. |
| FS-84 | Owner-managed operational retention for completed dispatch contacts, old sign-in device details, and closed invitation phone numbers. Added an audited contact export and linked the privacy notice from the portal and invitations. | Omalco must confirm its retention schedule and handling of historical audit snapshots, signed documents, backups, and visitor data before activation on a real company. |
| FS-89 | Retained the empty browser table-write allowlist and moved invitation creation to a validated database command. The application linter enforces the client table boundary. | Existing document upload clients still transfer bytes directly under Storage RLS. A complete audit of legacy Data API grants remains open. |
| FS-90 | Kept direct client writes to business audit ledgers revoked. Successful sign-ins come from the Auth session insert. Failures are recorded through a server-only RPC. | Production Data API acceptance. |
| FS-93 | Kept React's request-scoped session cache and explicit staff projection. The proxy loads role and session status in a single database request after verifying the Auth identity. | Before-and-after measurements on the five busiest production routes. |
| FS-100 | Response and bootstrap script nonces, production script restrictions, and retained camera permissions on scanner routes. | Confirm consented camera use on actual factory devices. |
| FS-118 | New approval and record-history actors use staff keys and keep display snapshots. The maintenance migration links same-company breakdown vendors when the recorded name has a unique match. | Reconcile ambiguous names, remaining spare-part suppliers, and legacy Auth foreign keys incrementally. |

## Verification

- Type checking, lint, and the production Webpack build passed. Lint reported five existing warnings. Execution policy prevented launching the production artifact on loopback. The signed-in scenarios used the isolated development server.
- Native PostgreSQL 17.12 replayed 384 migrations and 2 baselines, then passed the schema, permission, and independent-session checks. The matrix exercised 15 roles, 17 identities, 3,672 direct mutation refusals, 204 RPC role checks, 459 RPC input and role checks, 68 visibility checks, and 306 database policy checks across 3 private buckets. The focused approval, exception, CSP, and staff-browser tests passed 75 of 75 cases.
- `npm test` completed with 3,580 passing and 3 failing out of 3,583. The suspended-access source assertion still expected the old proxy query. It was updated to check the staff-session RPC and passed on a focused rerun. The full run preceded that test update. Two unrelated assertions still expect `DataTable` in the workflow register and `entityLink` in the search route.
- `scripts/verify-fs-access-local.mjs` is the signed-in acceptance script for the named disposable Supabase project. Its successful run saves the screen captures and `verification.json` in `docs/evidence/FS_ACCESS_APPROVALS_AUDIT/`. The report uses those fixtures for screen evidence.
- The signed-in local run covered 7 browser scenarios and 12 groups of role and database checks. It used 6 seeded synthetic identities and one newly invited staff member across 2 companies. Private Storage tests used the documents, technical drawings, and maintenance bills buckets.
- The production migration ledger contained 375 entries when inspected on 29 November 2026. None of the four workstream migrations were listed. The hosted Authenticator role had no PostgREST pre-request hook configured. Main and the named `codex/v1` ref both pointed to `a7b4ec0`. The designated working copy was detached, 36 commits behind those refs, with unrelated edits.
- A disposable PostgreSQL test used the Autopilot batch 7 purchase-order wrapper from repository history, which matches the hosted command shape. The migration preserved its price-evidence check and attached authority to the inner issue transaction.
- The maintenance identity check linked a uniquely named same-company vendor, kept the recorded name, and refused a foreign company's vendor.
- Catalog checks found 154 restrictive foreign keys and zero cascading deletes into the seven protected business tables. Authenticated staff lacked direct INSERT, UPDATE, and DELETE privileges on the 11 inspected audit, history, and movement tables. Anonymous callers lacked direct INSERT.

## Personal Data Inventory

| Source | Purpose | Retention presently implemented |
| --- | --- | --- |
| `app_users` and Supabase Auth | Staff identity, role, enrollment, and access | Deactivated staff and approval references remain available for access review and record attribution. |
| `invitations` | Activation, role assignment, and invitation trace | Removes phone numbers from expired or revoked invitations after the enabled company interval. Retains invitation status and role history. |
| `login_events` | Sign-in outcome and device investigation | Removes IP addresses and user agents after the enabled company interval. Retains dated sign-in outcomes. |
| `customers` | Customer contacts for orders and service | Eligible contacts can be exported by individually verified email or phone. Company records retain contact details under their documented obligations. |
| `dispatches` | Driver contact for deliveries | Removes the name and phone from completed deliveries older than the enabled company interval. Retains the shipment and its delivery facts. |
| Audit, amendments, signed documents, and backups | Historical evidence and recovery | The access workstream does not define a retention period for existing historical copies. Confirm the schedule before activating operational cleanup. |

## Change Map

- The four migrations are `20261128203021_fs_access_approvals_audit.sql`, `20261128203822_fs_record_history_and_authority.sql`, `20261128203823_fs_staff_privacy_and_identity.sql`, and `20261129081946_fs_low_margin_exception_authority.sql`.
- Updated the existing Users & Roles, Security Center, Approval Inbox, detail pages, procurement, and credit screens. Added a verification page, approval authority settings, privacy settings, and a public privacy notice.
- Added server actions in `lib/actions/staff-security.ts`, `approval-authority.ts`, `record-history.ts`, and `privacy.ts`. The shared History display is `components/modules/shared/record-history.tsx`. Updated the request boundary in `proxy.ts` and the Next.js response configuration in `next.config.ts`.
- Updated the role matrix, request-policy tests, invitation and audit assertions, and browser fixture wiring. Added the isolated signed-in receipt and screenshots.

## Release Checks

1. Reconcile the target migration ledger and confirm any existing PostgREST pre-request hook before introducing the staff-session gate.
2. Enable Auth TOTP enrollment and verification and verify an owner, an admin, and an accounts user can complete enrollment. Confirm the support and recovery procedure with another authorized owner.
3. Review the hosted Auth protection settings and enable leaked-password protection when available. Verify invite mail with a test address and confirm the tenant's real storage formats.
4. Repeat the owner, second approver, ordinary staff, dealer, and customer checks with hosted identities. Capture an actual factory scanner consent check.
5. Activate privacy cleanup only after an owner records the approved time window and checks the treatment of signed documents and legacy evidence.
