# 10 — Department handoff matrix (Phase 3, directive §9)

Each row of the directive's §9 table mapped to the code that raises it. "Event" means `private.fs_emit` → `domain_events` →
the notifications subscriber (`private.fs_sub_notifications`). "OLO alert" means `private.olo_p8_alert` (departments resolved to
roles through the orchestration routing on `/settings/orchestration`). "Workflow task" means an OLO task with `workflow_kind`
and `workflow_department`, which closes only when the underlying record proves the work (`private.olo_guard_workflow_task`).

Route awareness: OLO tasks and alerts are created only for the route an order actually takes (QC route, ageing, finishing,
mill finish, outsourced billets), and resolve when the business state moves on.

| # | Trigger | Department in §9 | Raised by | Status |
| --- | --- | --- | --- | --- |
| 1 | New RFQ | Sales and engineering | `handoff_new_rfq` on `quote_enquiries` insert → sales, tool room (die feasibility); resolves when quoted/discarded | **Added** `20261213700000` |
| 2 | Quotation created | Sales | Quotation workflow (`quote_created` trigger rule, AP-071 follow-up task on send) | Existing |
| 3 | Follow-up becomes due | Sales | OLO alert `olo_followup_overdue` → sales | Existing |
| 4 | Customer accepts quotation | Finance | OLO alert `olo_quote_accepted` → finance | Existing |
| 5 | PO received | Sales and finance | — The customer PO is a reference on the order (`customer_po_ref`), not a received document with its own state | **Gap** — D-09 |
| 6 | Commercial clearance completed | Production planning | OLO alert `olo_finance_cleared` → production planning | Existing |
| 7 | Order released | Production manager | Event `order.confirmed` → production manager | Existing |
| 8 | Billet preparation threshold | Foundry and stores | Workflow task `billet_allocation` (billet inventory) at queue rank ≤ 5; **plus** time-based deadline `prep_billet_deadline` → billet inventory, foundry | Existing + **added** `20261213600000` |
| 9 | Compatible billet unavailable | Procurement and foundry | Workflow task `billet_shortage` → procurement; deadline alert adds procurement when the route is purchase | Existing + added |
| 10 | Die preparation required | Tool room | Workflow task `die_preparation` at rank ≤ 3; **plus** `prep_die_deadline` → tool room | Existing + added |
| 11 | Job ready for extrusion | Production | Start-readiness gates (`start_ready`) on the order book and job; no separate push alert | Existing (pull) |
| 12 | Extrusion completed | Initial quality inspection | Event `job.completed` → quality; workflow task `initial_qc` | Existing |
| 13 | Material released for ageing | Ageing | Workflow task `ageing_release` / `ageing_cycle` → ageing | Existing |
| 14 | Treatment completed | Quality | Workflow task `final_qc` → quality after the ageing cycle | Existing |
| 15 | Final inspection approved | Cutting and downstream | Workflow task `fg_transfer` → packaging; finishing jobs created for the route | Existing |
| 16 | Value addition required | Finishing or machining | `handoff_value_addition` when a finishing job is planned → value addition; resolves when it leaves planned | **Added** `20261213700000` |
| 17 | Material ready for packaging | Packaging | Workflow task `fg_transfer` → packaging | Existing |
| 18 | Bundles prepared | Stores and dispatch | OLO alert `olo_packaging_completed` → dispatch, administration, finance, factory management; task `fg_receipt` → dispatch | Existing |
| 19 | Dispatch ready | Finance and logistics | Workflow tasks `dispatch_clearance` → finance, `dispatch_intimation` → dispatch | Existing |
| 20 | Loading completed | Gate authority | `handoff_loading_completed` when a loading session completes → dispatch, administration; resolves at gate exit | **Added** `20261213700000` |
| 21 | Goods dispatched | Finance and sales | OLO alert `olo_material_dispatched` → sales, finance, dispatch; event `dispatch.gated_out` | Existing |
| 22 | Delivery completed | Customer service and finance | Workflow task `delivery_confirmation` → dispatch; `dispatch_invoice` → finance | Existing |
| 23 | Payment due | Accounts and responsible salesperson | Workflow task `payment_followup` → finance; `olo_payment_due` alert | Existing (salesperson routing via OLO routing settings) |
| 24 | Operational and financial completion | Management and closure authority | Workflow tasks `closure_review` → sales, `final_closure` → finance | Existing |

Engineering is not a department in `private.olo_departments()`; die feasibility sits with the tool room, so row 1 routes
there. The owner can change which roles receive each department's work on `/settings/orchestration` (D-09).

## §11 task lifecycle — verified, not changed

| Lifecycle step | Where it is enforced |
| --- | --- |
| Assignment, reassignment | `assigned_to`; delegated reassignment trigger `zz_redirect_delegated_assignment` |
| Acknowledgement | `acknowledged_at` / `acknowledged_by`; OLO acknowledgement SLA (`ack_sla_hours`) |
| Execution with evidence | `completion_evidence`; `zz_guard_task_completion_criteria` refuses completion with unmet criteria and records `task_completion_checks` |
| Verification | Workflow tasks cannot be completed by hand: the source record (billet allocation, die preparation, QC, ageing, receipt, invoice) completes them (`b_guard_olo_workflow_task`). Changed sources need independent review (`zz_guard_task_source_assurance`) |
| Rejection, rework | QC rejection opens containment / reproduction workflow tasks; a failed source review blocks completion |
| Escalation | `workflow_escalation_level` 0–3 with `action_sla_hours`; notifications escalation in `fs_notifications_escalate` |
| Supersession | `workflow_cycle`; `resolved_by_system_at` / `system_resolution` when the condition clears |
| No duplicate active tasks | Unique `workflow_key`, `trigger_key`, `handoff_key` per company; partial unique index for metal variance tasks |

Not present: a second-person "verified/rejected" decision on ordinary (non-workflow) staff tasks. Which task types need it is
a business decision (D-09), so it is not invented here.
