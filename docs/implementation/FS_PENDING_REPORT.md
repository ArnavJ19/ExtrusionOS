# Fable Suggestions: the 37 items with coding left

Branch `feat/fable-pending`, 24 December 2026; brought up to date with `main` on 26 December 2026.

## Hosted database

Nine migrations were applied to AlExMS on 23 December 2026, one transaction each, after two rolled-back rehearsals. The ledger went from 580 to 589 rows.

| Migration | Hosted |
| --- | --- |
| 20261224100000, 101000, 103000, 104000, 105000, 107000, 108000, 109000, 110000 | Applied. Do not edit these files; change them with a new migration. |
| 20261224102000 (staff links, vendor links) | Held until this branch is deployed. It adds staff links that make an old query on the mobile tasks page ambiguous. |
| 20261224106000 (direct write boundary) | Held until this branch is deployed. The deployed dealer stock and foundry heat status screens still write directly. Corrected on 26 December 2026, before it was applied anywhere: it had also closed the general record form's own writes (customers, vendors, stock items, machines, packaging). |
| 20261224111000 (stock movement paging) | Applied and checked, 24 December 2026. |
| 20261224112000 (three commands that always failed) | Applied and checked, 24 December 2026. |
| 20261227100000 (dealer and document contracts) | Not applied. Descriptions only: trigger purposes and state column reasons for tables that came with `main`. It can go in at any time. |
| 20261227110000 (outsourced billet corrections) | Not applied. It can go in at any time; the outsourced billet edit form saves only once it is in. |

Order for release: deploy the app, check `/mobile/tasks`, dealer stock entry and a foundry heat status change, then apply 102000 and 106000.

## Faults found and fixed on the way

- Any company login, dealers included, could read, replace and delete files in six storage areas (PA2-005). Closed on hosted.
- Every read of `portal_users` failed with a policy loop. Closed on hosted.
- `generateDieTechnicalSheet` and `generateProfileTechnicalSheet` had no role check.
- The quotations page counted drafts in its conversion rate; every other screen excludes them.
- `/mobile/tasks` showed who acknowledged a task as its assignee.
- A credit note, statement or MIS pack with a damaged stored copy printed as zero. It is now refused.
- Changing a foundry heat's status could skip the measured charge.
- Saving a profile's production routing always failed in the database.
- Releasing small loads (under 700 kg) to production was always refused, for every role.
- Sign-outs were never recorded in the sign-in history.
- The outsourced billet edit form never saved: it had no validation rules, so its button did nothing, and the database had closed the table to it.
- The energy page loaded only the latest 500 readings, so an older date showed no readings and zero cost. It now reads exactly the chosen day.
- Customer, profile and die lists on eight forms stopped silently at 300 to 1,000 records. They are now searched on the server.

## What each item has now

| Item | State | Left for the owner or operations |
| --- | --- | --- |
| FS-01 | The six audit defects have permanent tests that run the database. | |
| FS-03 | CI date failures fixed. | Turn on branch protection with `.github/rulesets/main-release-protection.json`. |
| FS-08, 109 | Stock changeover per kind, old lot resolution with a second person. | Count and close each kind. |
| FS-24 | Automatic e-invoice and e-way queue, monthly return checked by two people. | Connect a GST provider. |
| FS-33, 34, 35, 87 | Work list for all eight stations, Hindi and large targets on the mobile screens, photos and voice on quality, containment, complaint, finishing, dispatch and die records. | Review the Hindi wording; try on factory devices. |
| FS-37 | Next action on heats, finishing receipts, NCRs, containment and complaints. | |
| FS-39 | Saved views, columns and CSV on every database page. | |
| FS-40, 138 | Verification code on 13 document types; customer messages carry the check link. | Print a sample of each. |
| FS-41, 105 | Types regenerated; every database call checked against the real signatures; stored snapshots read through generated contracts. | |
| FS-43, 51, 89 | Every command refuses former staff, unknown logins and visitors; every storage area tested for 17 identities. | Leaked-password setting in Supabase Auth; outside penetration test. |
| FS-44 | Stock movements page from the last row shown. On 500,000 movements page 45,000 fell from 497 ms to 4 ms, so the ledger does not need partitions. Long choice lists are searched on the server. | Record hosted timings. |
| FS-58, 75 | Borrowed customer metal with approval; spare and cycle counts follow the authority limits. | |
| FS-77, 133 | One money formatter, one percentage helper, lint rules against new private ones. | |
| FS-79, 117, 131 | Registry of 32 more record types, history and links on their pages. | |
| FS-91 | No browser code writes a table; lint keeps the exception list empty. | Decide which older modules to keep, hide or retire. |
| FS-92 | The 1,300-line record form is one screen and nine parts with their own tests. | |
| FS-94, 134 | No wildcard reads and no exceptions; 36 repeated reads use the shared readers. | |
| FS-101 to 104, 116, 118 | Triggers documented and merged, large commands split, policies merged, state lists enforced, staff and vendor links. | 102000 is held as above. |
| FS-108 | Every test runs the code, the database or a screen. 30 text-only files were replaced; a test refuses new ones. | Nothing. |
