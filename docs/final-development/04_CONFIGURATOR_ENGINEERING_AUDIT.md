# Systems configurator engineering audit (Phase 14, §45)

15 Dec 2026. Scope: the systems configurator committed on this branch, and how it relates to the separate fenestration workstream (D-01).

## Two codebases, one domain

| | Committed configurator (this branch, on hosted) | Fenestration workstream (D-01) |
| --- | --- | --- |
| Where | `lib/systems-configurator/*`, `app/(dashboard)/systems-configurator/*`, migrations from `20260515003000` to `20261201105000` | Uncommitted in the main checkout: 225 changed files, 89 migrations `20261212085500`–`20261214…`, specifications in `docs/fenestration/00–22` |
| State | Committed, tested, applied to hosted | Describes itself as "local and unverified" at batch 44. 9 of 89 migrations are on hosted, applied by another process. `20261213060000_fenestration_site_surveys` fails on any migration chain (enum vs text `system_type`). |
| Covers | Templates and formulas with engineering sign-off, cut list, glass list, beading, hardware BOM, material summary, cut optimization with offcuts, profile stock reservation, costing, quotation, order lines, released-output hand-off to production, PDF outputs, SVG elevation preview, profile-section DXF import (AP-048), dealer projects | Engineering model, design studio, section studies, composite sections, 3D solids, studio DXF/SVG export, glazing, hardware schedules, CAM/machine instructions, assemblies, installation drawings and sets, site surveys, commissioning, drawing register and transmittals, portal care (warranty), supply handoffs |

Phase 14 here does not copy fenestration features into the branch. Doing so would create a second engine for the same records and a merge conflict with D-01. Its requirements are carried in the canonical matrix (rows P14-04 to P14-06) with the workstream named as the owner.

## §45 integrations: committed state, verified

The new read `configurator_integration_command` (migration `20261215800000`) shows the state of each integration for any configuration: linked, gap, not recorded, or not in this release.

| Integration | Committed implementation | Controlled-record check added in Phase 14 |
| --- | --- | --- |
| Profile master data | `system_profiles.profile_id` → `aluminium_profiles`; the cut list copies code, name and kg/m | Unlinked line, inactive or deleted profile, code drift, kg/m drift above 2 % (D-35) |
| Profile drawing revisions | `aluminium_profiles.drawing_approval_status`, `drawing_revisions` | Profile drawing not approved |
| Hardware libraries | `hardware_items`; BOM lines carry `hardware_item_id` | Unlinked or inactive item |
| Glass specifications | `glass_items`; glass lines carry `glass_id` | Unlinked or inactive glass, thickness drift |
| Approved system rules | Template formula with engineering sign-off (`system_formula_signoffs`, fingerprinted) | Map shows the sign-off state for the current formula version |
| Bill of materials | Cut, glass, beading and hardware lines plus the material summary | Counted on the map |
| Cutting lists | `system_profile_cuts` | Missing cut list once calculated |
| Material optimization | `profile_optimization_runs`, offcut reuse | Counted on the map; engine audited below |
| Inventory availability | Profile stock reservations by configuration | Counted. Hardware and glass are not reserved against stock (gap). |
| Hardware procurement | Not linked: the hardware library is not an inventory item master | Reported as not in this release (fenestration supply handoffs) |
| Costing | `costing-engine.ts` from the cut, glass and hardware lines | The map states whether a cost exists. No amount is returned in the read. |
| Quotations | `quote_id`, quote integration and integrity migration `20261008030000` | Quoted without a quotation, deleted quotation, customer mismatch |
| Manufacturing orders | `system_order_links`, atomic hand-off, released-output gate (`20261029150000`) | Stale order lines after a change, order without lines, in production without a hand-off |
| Installation documentation | None committed | Not in this release (fenestration installation) |
| Customer projects | `customer_id`, free-text project name | Customer mismatch against quotation and order |
| Warranty and replacement | Quality complaints only | Not in this release (fenestration portal care) |

## Technical audit

| Area | Finding | Evidence | Disposition |
| --- | --- | --- | --- |
| Cut optimization | Over 150 deterministic random runs every cut is placed or reported unplaced, no bar is overfilled, a cut longer than the bar is never placed, and reusable offcuts respect the minimum. | `tests/phase14-configurator-unit.test.mjs` | Verified |
| P14-A2 bar accounting | A bar's `usedLengthMm` includes saw kerf and its `wasteMm` counts the kerf again, so used + waste exceeds the bar length by the kerf. Run totals use cut lengths only and are correct. The double count affects only the per-bar display. | Same test (identity cut lengths + waste + reusable offcut = bar) | Recorded. Not changed here because `profile-optimization.ts` is modified by D-01. Fix when D-01 merges. |
| Fit check | A new bar's first cut is tested with one kerf added. This is conservative: a cut exactly kerf shorter than the bar opens a new bar rather than fitting. | Code review, `profile-optimization.ts:109` | Accepted (safe side) |
| DXF section import | Exact areas for polylines and circles; voids by nesting; inch drawings converted to mm; open outlines refused rather than guessed; binary files refused; kg/m = net area × alloy density. | Phase 14 unit test, AP-048 tests | Verified |
| DXF export | No committed exporter. The fenestration studio DXF is uncommitted. | — | Not in this release (P14-05) |
| 2D drawings | SVG elevation preview and PDF outputs (cutting list, glass list, BOM, quotation). Not dimensioned engineering drawings. | `system-elevation-preview.tsx`, `lib/pdf/systems-configurator-pdf.ts` | Partial |
| 3D, cross-sections, hardware placement | None committed | — | Not in this release (P14-05) |
| Engineering constraints | Template validation rules, formula validation, engineering sign-off before release. No structural check. No engineering or structural certification is generated or implied. | `template-formula-validation.ts`, `20261201103000` | Verified; structural validation is D-01 specification 10 |
| Manufacturing outputs | Output release fingerprints the rules and rows, and hand-off is atomic. Phase 14 adds the check that output lines resolve to controlled records. | `configuration-release-sql.test.mjs`, `phase14-configurator-sql.test.mjs` | Verified |
| Revision control | Output revisions and rule revisions (`configuration_output_revisions`, `configuration_rule_revisions`) | `20261029150000` | Verified |

## What blocks the remainder

The remaining §45 items are the D-01 workstream: parametric engineering model, dimensioned 2D drawings, 3D, sections, hardware placement, DXF export, installation documentation, and warranty. Before the owner merges it, it needs:

- the `site_surveys` enum defect fixed;
- a single ordered chain replayed on PGlite and PG17;
- the 80 unapplied migrations reconciled with the 9 already on hosted.

After the merge, P14-A2 and the per-bar display should be corrected in that code.

## Review fixes (PR #28, migration 20261215900000)

- **Stale order link.** `system_order_links.configuration_updated` only records whether the project status moved when the order was linked, so it is not a staleness signal. A link is now stale when the configuration's output revision counter moved after `linked_at`.
- **Released.** The flag now follows the hand-off gate (`private.assert_configuration_output_release`):
  - the latest snapshot is ready, with nothing unresolved or estimated;
  - the snapshot matches the current output and rule revisions;
  - the snapshot has an approved review, for that output, by someone other than its author.
  
  An output revision row alone no longer counts as released.
- Both changes are read only. They read the revision tables directly rather than calling the revision helpers, which insert rows and take locks.
