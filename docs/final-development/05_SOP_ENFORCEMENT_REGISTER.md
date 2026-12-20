# 05 — SOP enforcement register (§57)

**As of:** 19 Dec 2026, branch `feat/phase20-release`.

This register covers the executable procedure engine and the database gates that enforce operating rules. The engine is in place. Omalco's procedure **content** is not: no operating parameter was invented, and the 36 §13.1 areas stay "missing" until a business owner writes and releases each one (D-11).

The file number 05 was already used by `05_REPOSITORY_SECURITY_REPORT.md` (Phase 15). Both files are kept.

## 1. Procedure engine (§13)

| Capability | Enforced by | Evidence |
| --- | --- | --- |
| Version control and maker-checker release | `procedure_versions`. A plan is released by a reviewer who is not its author. | `20261022390000`, `20261028010000` |
| Mandatory sequence, parallel groups, conditional steps | Run view `allowed_steps`. A conditional step applies only when its `when` condition holds. | `20261213800000`; `tests/phase4-*` |
| Qualification of the performer | `private.sop_require_qualification`, checked at start and at completion. A qualification that is expired, revoked or outdated by a revision does not count. | `20261213800000` |
| Measurements within approved ranges | Out of range → independent rework review | existing |
| Instrument evidence | The instrument must be active, its latest check passed and still valid, and the reading inside its range | `measuring_instruments`, `instrument_checks` |
| Photo, document, signature, QR | The stored object must exist in the run's folder. A signature is the registered full name. A QR scan must match a record of the company. | `20261213800000` |
| Mandatory waiting period | 1 minute to 7 days after the previous step; an earlier entry is refused | `wait_minutes` |
| Link to business commands | A released checklist cannot complete while its linked record is outside the accepted states. Transaction steps are rechecked at submit and at completion. | Phase 4 SQL test |
| Coverage | `/tasks/procedures/coverage` shows each of the 36 areas as covered, instructions only, draft or missing | `sop_coverage_command` |

## 2. Database gates that enforce operating rules

These hold however the change arrives: page, API, offline replay or SQL by the `authenticated` role.

| Rule | Gate | Phase |
| --- | --- | --- |
| Chemistry approved independently before a heat is released | release guard plus AUD-001 audit evidence | 1, 6 |
| Inventory balance matches the ledger at commit | `20261213200000` | 2 |
| No outflow leaves a ledger account negative | `zz_p10_ledger_nonnegative` (commit time) | 10 |
| Material moves only when released (holds, restrictions, concessions) | P8 release decision and restriction guards | 8 |
| Frozen schedule changes need an approved reschedule request | P5 frozen-schedule trigger | 5 |
| Discount, price floor, payment and concession authority | `p11_discount_guard`, `p11_floor_guard`, `p11_payment_guard`, `p11_concession_guard` (enforced once a rule exists) | 11 |
| Workflow tasks close only when the source record proves the work | `b_guard_olo_workflow_task`, `zz_guard_task_completion_criteria` | OLO, 3 |
| Recipe changes stay within approved limits and scope | `mes_command`, `p7_recipe_scope_fixed` | 7 |
| Maintenance condition rules need a second person | `die_engineering_command` | 9 |
| Recovery drills and go-live results need a second person | `continuity_command`, `acceptance_command` | 17, 20 |
| Consequential records are append-only or keep before/after history | P15 audit catalogue: 47 history triggers, 2 append-only tables | 15 |

## 3. Alternative write paths (§56 item 6)

| Path | Control | Evidence |
| --- | --- | --- |
| Direct table writes by signed-in users | Command-only tables: RLS plus revoked grants. Tests assert that the command is the only path, for example "P9 the command is the only path". | phase SQL tests; native batch 2: 3,672 direct-mutation refusals |
| Signed-out callers | No table, view or sequence privilege, now and by default | `20261216100000` (not applied on hosted, D-41) |
| Offline replay | The same commands replayed by request ID, recorded once (`offline_receipts`) | AP-094, P17 |
| Service role | Server-only and never imported into client code (CLAUDE.md §5.5). It bypasses RLS by design, so triggers, not policies, hold the invariants above. | `scripts/security/scan-repository.mjs` |

## 4. Open

- D-11: procedure content for the 36 areas. The SOP engine has no released Omalco procedure on hosted (hosted has no transactional rows).
- D-09 (c): second-person verification of ordinary, non-workflow staff tasks.
- Clock-window restrictions (for example "only on shift A") are not implemented. No requirement names one yet.
