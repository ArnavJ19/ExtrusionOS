# Legacy software and documentation

6 December 2026

## First-generation modules

| Area | Current path | Open decision or development |
| --- | --- | --- |
| Maintenance and energy | Server commands for breakdowns, maintenance spares and charges, meter readings and rates. Their posted evidence feeds press history and job costing. | Finish moving and verifying the remaining legacy edit paths. |
| Automation | The live scheduler, event register, delivery queues and system health are available to authorised staff. | Confirm the FS-96 retirement plan for any unused legacy rule entry and schedule. |
| Tenders and exports | Feature flags gate the linked commercial registers. Quotes and sales orders retain their links. | Omalco confirms whether both registers are used and verifies the remaining export workflow. |
| CRM and compliance | Customer record links and the renewal calendar connect the main sales and certificate workflows. | Confirm the activities and document types staff need and review the remaining legacy mutations. |
| Data centre | Existing company export, import and retention routes remain the entry points for signed-in staff. | Review old exchange jobs and confirm which are still part of the operator workflow. |

## Usage and structural review

FS-106 uses the existing per-role navigation visit counts. The current navigation view shows a 28-day range. A keep, hide or remove decision requires 90 days of actual operating evidence and a review of how the module is used outside navigation. Export the authorised usage counts and compare them with table occupancy and writing workflows after the pilot.

For FS-135, run `node scripts/review-fable-legacy-schema.mjs` from the repository. It replays the current schema in a disposable local database, then inventories public and private tables. It reports tables with no detected business foreign key and no detected routine or view relationship. Foreign keys to shared company, staff and role tables do not count as a business link. Function source matching can miss dynamic names and may count incidental mentions. Review the application, reports, external integrations and retained records before deciding whether to connect, hide or retire a candidate.

The 6 December working-source replay applied all 495 files and reviewed 870 tables. Of these, 184 had no business foreign key and 46 had no detected routine or view relationship. Nineteen of the 20 candidates in the overlap have an exact table-name mention in the app. The remaining candidate, `public.die_health_metrics_orphans`, still needs its historical purpose and external use checked. Real occupancy and usage require Omalco's operating evidence.

Keep reviewed decisions and their evidence in the documentation home. [Documentation home](../DOCUMENTATION_HOME.md)
