# FABLE Batch 4 Hosted Migration Receipt

On 18 November 2026, four migrations were applied to AlExMS, Supabase project `pkawmdxtmsdgigsehcmb`. The hosted ledger increased from 308 to 312 entries. The separate roadmap Phase 4 release was already recorded in the ledger. [Earlier Phase 4 receipt](SUPABASE_FABLE_PHASE3_4_APPLY_2026-11-18.md)

| Source migration | Hosted version | Source SHA-256 |
| --- | --- | --- |
| `20261118120244_fs_batch4_quarterly_access_review.sql` | `20261118133326` | `5f3b4808a767e75da6679e542b267e37f5b57a9a73f39e34c5b849c09f791c27` |
| `20261118115204_fs_batch4_company_configuration.sql` | `20261118133937` | `a2b1cda311a09bee759ae93a7edf27ff6a1aae5ea0af48f9bcb1bbb8b04cbc7c` |
| `20261117114000_fs_entity_reference_registry.sql` | `20261118133944` | `0225b8bc0d0f40336277f48d9d689c904673ba1fae2c4c24eacf0cc37bda462f` |
| `20261118115944_fs_batch4_reconciliation_evidence.sql` | `20261118133951` | `e51a76b11597a8747e5113721486bb1ee7cff82e1e90fd87e1a3179c1b0820b2` |

The reference registry supplies the table and validation functions required by reconciliation evidence. The reconciliation migration explicitly grants production link health execution to authenticated users and denies anonymous execution because this RPC was new to AlExMS.

## Verification

- The local compatibility replay used 331 migrations and two baselines. It passed 30 Autopilot Batch 10 and roadmap Phase 4 SQL checks. The separate development replay passed 28 SQL and authority checks for Batches 2 through 4, including the later permissions migration.
- The hosted catalog matched all 13 local function body hashes, security-definer flags and execute grants. The inventory unit guard and both tasks and notifications trigger pairs were enabled. The registry held all 20 expected types, with RLS and read access for authenticated users and no client table writes.
- A read-only hosted check returned `2026-10-01` as the quarter start and confirmed the snapshot function includes invitation redemption eligibility. The catalog confirmed that the existing settings writes and service-role invitation RPC remained available. The local replay exercised an owner using the legacy write and the new settings RPC, then verified that the later permissions migration closed the legacy writes.
- Security Advisor flagged five additional authenticated security-definer RPCs. The RPCs derive tenant identity and check roles, and the hosted catalog confirmed that anonymous users cannot execute the changed functions. The existing anonymous RPC warning and 23 view errors matched the baseline. [Authenticated RPC advisory](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable), [anonymous RPC advisory](https://supabase.com/docs/guides/database/database-linter?lint=0028_anon_security_definer_function_executable), [view advisory](https://supabase.com/docs/guides/database/database-linter?lint=0010_security_definer_view)

## Remaining Release Step

`20261118133343_fs_batch4_close_company_configuration_writes.sql` is pending. The latest ready production commit at verification, `5fbfae8b44cf65b24566b8570e63384c40cd6798`, still writes directly to `companies` and `company_settings` from its settings and branding forms and operational controls. Apply the permissions migration after an application release moves those callers to `save_company_configuration` and an owner or admin verifies the flows against AlExMS.

The application release and signed-in hosted acceptance remain pending. The source files and this receipt are in the detached `.worktrees/codex-v1` worktree.
