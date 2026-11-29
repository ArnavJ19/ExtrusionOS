# Planning, tooling, and customer promises

29 November 2026

| Item | Connected behaviour |
| --- | --- |
| FS-26 | The press board suggests a slot from the approved profile/press rate, die-change allowance, shift calendars, maintenance, existing slots and compatible billet. Dragging a scheduled card or using **Move slot** opens the reviewed save. Auto-arrange uses the same standard when available. The order calculator estimates dispatch from feasible production followed by finishing and packing. Breakdowns and die failures flag the affected orders and surface alternate slots. |
| FS-27 | The weekly material plan nets billet demand from jobs and open lines against free billet, expected purchases and planned heats. It lists the driving records, packaging/consumable reorder levels and die replacements. The owner approves the plan snapshot. Staff can raise a purchase requisition or a foundry planning task and close the handoff against the actual PO or cast. |
| FS-53 | Production managers approve a measured recipe revision for each profile/press pair. A running job references the revision captured at start. The operator records actual settings on the completed job. The card shows the latest recorded run, the best recovery and speed, and a candidate revision after three qualified runs. Ageing uses the existing treatment recipe register. |
| FS-54 | The development board carries the drawing, feasibility measurements, accountable owner, die commercial terms, receipt inspection, trials, selected customer sample and approval. Passing dimensional evidence gates release. Commercial terms flow through the existing quote and invoice path. |
| FS-55 | Tooling has dated installations, inspection and replacement thresholds, and service history. The physical press push log drives the count, including void corrections. Due tasks follow push-count changes and the daily calendar check. |
| FS-56 | The press schedule and approved minimum soak set the oven load-by time. A scan validates the die and records load or unload. The current dwell timer compares with the approved limit. An unload outside the temperature or soak standard records the attempt and returns it to preparation. Die history keeps the actual elapsed dwell. |
| FS-68 | The owner cockpit and OTIF report count proof-backed delivered weight by first promise, including split shipments. Later dates and reasons remain in history. The report breaks down results by customer, salesperson, profile and cause. |

Six additive migrations, from `20261201200000` to `20261201200500`, contain the workflow tables and command changes. The new tables have RLS enabled with direct employee and anonymous grants revoked. Public commands take company and role from the authenticated session. Trial photos are company-scoped and use expiring access URLs. Camera access is scoped to the press-planning route.

## Verification

- Native PostgreSQL replay succeeded for all 343 baseline and migration files. The focused tests also replayed the chain in PGlite.
- The 46 focused checks cover maintenance, press downtime, known and unknown die return dates, multi-shift promises, recipe history, tooling tasks and voids, oven scan mismatches and out-of-standard unloads, purchasing handoffs, development release gates and split delivery.
- A native PostgreSQL check used two independent authenticated sessions to request 1,000 kg of billet commitments against 750 kg of stock. PostgreSQL admitted the first 500 kg booking and refused the second.
- All 14 Chromium scenarios passed with synthetic role sessions and real application server actions. The [evidence index](../evidence/FS_PLANNING_TOOLING/README.md) contains 18 desktop and phone captures.
- The production build compiled the new planning route. A request to the running build confirmed the route-scoped camera response header and the authentication redirect.
- The database catalog and public TypeScript contracts were regenerated from the replayed schema.

## Factory Acceptance

- Load Omalco's approved profile/press settings, billet specifications, shifts, oven dwell limits and OTIF tolerance. Intelligent estimates require an approved recipe and verified compatible billet. Existing slots and legacy manual planning still use the configured shift capacity when a recipe has yet to be approved.
- Walk one live order through auto-arrange, die preparation, job execution, dispatch, and proof of delivery. Confirm the resulting original-promise OTIF with the sales and dispatch teams.
- Run the oven camera on a physical operator device, attach and open a real trial photo, and confirm purchasing and foundry handoffs with the assigned roles in staging.
