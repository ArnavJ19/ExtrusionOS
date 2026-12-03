# Fable Suggestions Phase 3 and 4 hosted migration receipt

Date: 18 November 2026 (Asia/Kolkata). Target: AlExMS, Supabase project `pkawmdxtmsdgigsehcmb`.

The user requested the Phase 3 and Phase 4 migrations. The roadmap's Phase 3 is the connected-workflows phase, not development Batch 3. The existing Phase 3 weighing-evidence migration had already been applied. The Phase 4 report identifies four migrations and the Autopilot Batch 10 prerequisite; all five were applied in that order. Each was submitted as its complete source file through Supabase MCP and individually confirmed in the hosted migration ledger. The ledger increased from 303 to 308 entries.

| Source migration | Hosted ledger version | Source SHA-256 |
| --- | --- | --- |
| `20261117101000_fs_document_weighing_evidence.sql` | `20261117140020` | Previously applied; see the Batch 9 and FS receipt. |
| `20261117100000_autopilot_batch_10.sql` | `20261118104206` | `9da84536920f46ec0c2703dc317779c3e981e782e04ddfc19b3d51aa7d2262a9` |
| `20261118100000_fs_phase4_promises_otif.sql` | `20261118104236` | `e4ceed8a10d3534c0e2c5be2f3f3d72c7d539b2861b4906af615b11172ba5724` |
| `20261118110000_fs_phase4_finance_outlook.sql` | `20261118104241` | `4f8350f13506a08f175eef34db235328d3be27909131a2a93291e59720ab6147` |
| `20261118120000_fs_phase4_planning_cockpit.sql` | `20261118104246` | `98c94886d7ab83130d8a6a6fd6d5fc6d1e934cc3d928fe48193a9e7e0f013e3a` |
| `20261118130000_fs_phase4_completion.sql` | `20261118104252` | `51a86d0e15c38138cb9afbd1df0800168a76f491d716fe6b27bbbdd18696e61a` |

The five newly applied sources belong to the root checkout. The earlier weighing file belongs to `codex/v1`. Supabase MCP assigned hosted timestamps independently of the repository filenames, continuing the existing ledger pattern; matching a filename timestamp to a ledger version would therefore be incorrect. No blanket history repair was performed. Earlier Phase 3 recommendations without completed migration files are not represented as implemented by this receipt.

## Verification

- A local PGlite replay combined the previously recorded hosted foundation and Batch 9 order with the five source files above. Fourteen Autopilot Batch 10 SQL tests and sixteen Phase 4 SQL tests passed, 30/30 in total, including tenant and role refusals.
- All 79 selected public/private function bodies and security-definer flags matched the local replay using normalized body hashes.
- All 31 new public tables were present with RLS enabled; none granted anonymous select/insert/update/delete or authenticated insert/update/delete privileges in the catalog checks.
- All nine intended tables were present in the `supabase_realtime` publication. Promise-tracking and correction-history triggers were enabled. `intelligence.morning` was registered, and the existing hourly, nightly and morning cron jobs were active. Later execution and delivery were not observed.
- The security advisor reported the same 23 pre-existing security-definer view findings at ERROR level, one anonymous definer-function warning and the leaked-password-protection warning. Authenticated definer-function warnings increased from 239 to 256 and RLS-without-policy informational findings from 116 to 134. These categories need review in context; the table and gateway privilege checks above do not certify the entire project as security-clean.

## Scope and limits

The separate development Batch 3 migration `20261117110000_fs_credential_acceptance_and_nitriding.sql` was not applied as a Phase 3 migration. It revokes an older invitation function. Vercel's latest ready production deployment was commit `c9f6c7b80b944cfdd4936f09c19765947da60a67`, whose invitation route still calls that function. Applying this migration before coordinating the matching application release would break invitation acceptance for deployments using AlExMS; the live deployment's database binding was not independently verified here.

No application or server deployment, Git commit, push, merge or Auth configuration change was performed. The deployed application predates the Phase 4 UI. Real signed-in Supabase Auth/RLS/Storage and Realtime acceptance, the first scheduled job runs, native PostgreSQL 17 replay for this exact five-file combination, and factory acceptance remain unverified. Docker was unavailable for a new native replay during this operation. Physical weighing, authoritative settings, and partially implemented catalogue recommendations remain separate acceptance work.

Previous receipt: `docs/implementation/SUPABASE_BATCH9_FS_APPLY_2026-11-17.md`. Phase 4 implementation details: root checkout `docs/implementation/FS_PHASE4_BATCH_1_REPORT.md`.
