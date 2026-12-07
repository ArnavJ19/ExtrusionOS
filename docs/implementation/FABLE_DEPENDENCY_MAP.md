# ExtrusionOS FABLE Dependency Map

The 139 recommendations describe a factory and order-to-cash system for Omalco. A confirmed order drives capacity and material demand. Actual metal, quality, dispatch, and financial records flow back into the order, so staff can trace a shipment to its source and the owner can reconcile stock, cost, delivery, and cash.

The workstreams describe operational handoffs in the catalogue and recent implementation reports. The complete index preserves all 82 direct prerequisite links from the Batch 10 tracker in both directions. The progress tracker records the latest source evidence and each outstanding check. [FABLE catalogue](../../FABLE_SUGEGSTIONS.md), [FABLE progress tracker](FS_PROGRESS.json), [Dispatch, recall, counts, and scrap report](FS_DISPATCH_RECALL_COUNTS_SCRAP_REPORT.md)

## How the plant and business connect

```mermaid
flowchart TD
    Quote["Enquiry, quote, and confirmed order"] --> Plan["Customer promise, press plan, and material demand"]
    Plan --> Material["Bought billet or foundry heat"]
    Plan --> Job["Press job and actual production"]
    Material --> Job
    Job --> Quality["Stock, inspections, and finishing custody"]
    Quality --> Gate["Approved manifest, scanned load, and weighbridge"]
    Gate --> Delivery["Dispatch and delivery acceptance"]
    Gate --> Finance["Invoice, collections, and Tally"]
    Quality --> Recall["Trace, hold, NCR, and rework"]
    Delivery --> Trace["Shipment and packed-line evidence"]
    Finance --> Trace
    Trace --> Recall
    Job --> Scrap["Weighed scrap and remelt"]
    Recall -->|reinspection| Quality
    Recall -->|weighed rejects| Scrap
    Scrap --> Material
```

The physical chain carries heat and billet identities, job and order lines, inspection and bundle records, and invoice packing keys. The release, security, and data contracts protect those records. Events, task screens, search, and KPIs put the same evidence in front of the right staff.

## Work that can run in parallel

Rack counts and scrap reconciliation can progress separately once the signed stock and weighed scrap records are available. Both feed Data Health. Loading and recall share QC release and hold state, so exercise them together on the same bundle and dispatch. Navigation and accessibility work can use the agreed record and permission contracts while plant workflows are verified. Instrument feeds can be added to the existing weighing and inspection workflows as devices are available.

Factory acceptance of the latest connected work uses Omalco's approved dispatch tolerance and hold-and-release policy, a real heat-to-invoice trace, signed rack counts, and yard tickets. [Factory acceptance checklist](FS_DISPATCH_RECALL_COUNTS_SCRAP_REPORT.md#factory-acceptance)

## Workstreams


### Release and factory pilot

FS-01, FS-02, FS-03, FS-04, FS-05, FS-07, FS-45, FS-52, FS-88, FS-108

FS-03 and FS-108 give each change repeatable checks. FS-02 supplies a staging environment and signed-in role accounts so FS-01 can be exercised on realistic workflows. FS-04 ties the approved commit, migration ledger, and deployment together. FS-07 watches errors and uptime, and FS-45 proves that a backup can be restored. FS-52 turns the verified procedures into operator training.

FS-05 uses the stock ledger and mass balances from FS-08 and FS-09 to reconcile signed openings and the parallel run. FS-88 reads the staging, stock, and recovery evidence into one readiness view. Together these produce a rehearsed cutover and a release record that tells Omalco what has been proved.

The release and factory pilot report records the FS-88 readiness checklist, FS-07 root recovery and database-independent liveness, FS-52 guides and feedback, and FS-108 test layers. The recovery runbook connects the FS-45 restore and reconciliation to FS-88 sign-off. [Release and factory pilot](FS_RELEASE_FACTORY_PILOT_REPORT.md), [Factory recovery](FS_FACTORY_RECOVERY_RUNBOOK.md)

### Access, approvals and audit

FS-06, FS-42, FS-43, FS-51, FS-75, FS-79, FS-84, FS-89, FS-90, FS-93, FS-100, FS-118

FS-06 and FS-118 establish who a user is and which staff record their work belongs to. FS-93 gives each request one session context. FS-89 puts operational writes behind server commands, FS-75 supplies approval rules and delegations, and FS-42 protects posted records. FS-90 records the actor and event, and FS-79 displays that history to permitted roles.

FS-43 checks roles, rows, RPCs, and Storage against those same rules. FS-51, FS-100, and FS-84 govern access hardening, content security, and retention. This gives purchasing, QC, dispatch, and finance one way to answer who acted, who approved, and what the actor could see.

FS-75 rules cover receivable write-offs and stock movement corrections. Their monthly report identifies the invoice or stock item. FS-79 shows the audit trail on foundry heats, purchase orders, packaging materials and packaging purchase receipts. Authorised packaging staff can trace stock and receipt corrections while receipt amounts follow the existing financial field rules. [Access, approvals and audit](FS_ACCESS_APPROVALS_AUDIT_REPORT.md)

### Database contracts and master data

FS-41, FS-46, FS-81, FS-82, FS-101, FS-102, FS-103, FS-104, FS-105, FS-116, FS-136

FS-81 governs the customer, profile, die, and material masters that documents and transactions refer to. FS-82 gives dates, shifts, and financial periods one business definition. FS-116 replaces important soft references with keys, and FS-104 aligns database transitions and screen states. FS-41 and FS-105 expose typed database and JSON contracts.

FS-101 maps trigger behavior, FS-102 breaks out large database functions, FS-103 uses the FS-43 permission tests to protect index and policy changes, and FS-136 leaves a single callable path where overloads exist. FS-46 uses CI and replay evidence to carry those changes through migrations. Together these give the plant and commercial workflows dependable identities, dates, states, and interfaces.

### Legacy software and documentation

FS-91, FS-96, FS-106, FS-107, FS-135

FS-91 moves older modules onto the server write paths from FS-89. FS-96 makes an explicit decision about the rule builder and uses FS-13 for any real event-driven replacement. FS-135 identifies structurally unconnected tables, and FS-106 adds usage evidence to decisions about legacy tables. FS-107 records the current decision, documentation, and archive location.

This group gives staff a clear route to the current workflow and gives maintainers evidence for retaining, connecting, hiding, or retiring old surfaces.

The legacy report records the current module paths and the local catalog audit used to review disconnected table candidates. [Legacy software and documentation](FS_LEGACY_SOFTWARE_REPORT.md)

### Demand, pricing and quotations

FS-20, FS-22, FS-66, FS-71, FS-72, FS-121

FS-121 connects a qualified enquiry to a quote. FS-20 combines material price, conversion costs, and margin authority. FS-22 supplies approved system configurations, bills of material, and cut lists where relevant. FS-66 publishes standard-section prices and supports counter sales using the weight basis from FS-65.

FS-71 aggregates the resulting order book and uncertain demand. FS-72 connects fixed-price demand and confirmed bookings to the metal position, using purchasing and stock evidence. The output is a priced order and a demand signal that capacity planning, purchasing, and the owner can use.

### Planning, tooling and promises

FS-26, FS-27, FS-53, FS-54, FS-55, FS-56, FS-68

FS-54 provides trials and approval history for a new profile or die. Its accepted evidence helps establish the FS-53 recipe. The finite-capacity schedule in FS-26 uses eligible presses, dies, tooling from FS-55, material readiness, and the timing of jobs. FS-56 turns the schedule into an oven plan and records dwell in the FS-16 die history.

FS-27 takes order and schedule demand against known stock and incoming material and proposes purchases or heats. FS-68 preserves the first customer promise and uses keyed shipment quantities and the KPI definition in FS-77 to measure on-time-in-full delivery. Together these connect a promise to an executable plan and show whether the actual shipment met it.

### Stock, ownership and locations

FS-08, FS-58, FS-62, FS-63, FS-64, FS-65, FS-83, FS-109, FS-119, FS-137

FS-109 consolidates physical billet identity. FS-08 records receipts, transfers, consumption, and balances for material; FS-119 is the legacy-retirement scope inside FS-08. FS-65 gives measured and theoretical weights a common interpretation. FS-58 keeps customer-owned metal attributable to its owner, FS-62 makes stock findable by location and length, and FS-64 makes offcuts selectable for work such as FS-22 cut optimisation.

FS-63 uses signed FS-08 counts and FS-139 discrepancies to schedule blind counts, recounts, and approved adjustments. FS-137 determines the location model before FS-83 extends it to a second site. The output is a stock position that can be physically found, traced, counted, and reconciled by ownership and location.

### Foundry, scrap and instruments

FS-09, FS-14, FS-29, FS-47, FS-112, FS-120

FS-14 draws exact charge lots, records additions, and uses the approved chemistry limits in FS-112 before a heat can be released. FS-47 can feed readings from spectrometers, weighbridges, press counters, and meters into the respective business transactions. Instrument feeds and the approved manual paths supply evidence to the same workflows.

FS-120 records weighed scrap lots and their movements. FS-29 takes those movements and the FS-14 charge sheets to reconcile what was produced, remelted, sold, and left in the yard. The totals feed the foundry part of FS-09, which also balances material across other production stages. Together these produce released heat evidence and a measurable metal and scrap loop.

### Press and asset performance

FS-15, FS-16, FS-30, FS-31, FS-124, FS-125

FS-15 records actual press output, runtime, and stoppages by job. FS-30 handles maintenance, spares, and breakdowns, and FS-124 links each relevant breakdown to the running job and its downtime. The resulting availability feeds the schedule in FS-26. FS-31 connects metered consumption with measured output and supplies FS-123 for allocation to job cost.

FS-125 builds die health from keyed jobs, corrections, trials, QC, and nitriding. FS-16 uses that history for die life and correction decisions. This gives planners and supervisors a shared view of what the press produced, why it stopped, and which asset needs attention.

### Quality, finishing and traceability

FS-10, FS-11, FS-17, FS-18, FS-57, FS-80, FS-110, FS-111, FS-113, FS-114, FS-122, FS-139

FS-80 pins the approved drawing revision. FS-17 defines checks and certificates, FS-111 links inspections to their physical subjects, and FS-110 supplies a common inspection and release record. FS-113 links jobs to order lines. FS-18 carries the released material through vendor dispatch, receipt, and measured finishing custody. FS-114 ties the eventual invoice goods lines to packed lines.

FS-10 follows those links and the billet and stock evidence forward and backward. A confirmed rejection uses FS-11 to contain affected stock and identify shipments, FS-122 to own the complaint or NCR and corrective action, and FS-57 to track rework through a fresh FS-110 inspection. Scrap enters FS-120. FS-139 checks the completeness of the links and points people to discrepancies. Together these form a traceable release and recall workflow.

### Dispatch, documents and delivery

FS-19, FS-24, FS-40, FS-61, FS-70, FS-115, FS-126, FS-138

FS-40 provides readable labels and documents. FS-126 records a physical load scan and the operator. FS-19 checks the scanned set against the approved manifest and the current FS-18 and FS-110 release evidence before existing dispatch stock posting. FS-115 supplies finalized weighbridge evidence and independent manual approval. FS-09 compares packed gross with vehicle net using the approved tolerance, and FS-139 surfaces unresolved differences.

FS-61 binds gate events to vehicles, purchases, dispatches, and gate passes. FS-24 ties dispatch and invoices to e-way bills and e-invoice evidence. FS-138 carries the same record links across packing lists, certificates, invoices, and messages, including FS-48 delivery. FS-70 captures customer acceptance. Together these produce a verified truck release, a connected document pack, and delivery evidence.

Issued credit notes print a signed verification QR and link to invoice reconciliation. [Dispatch, documents and delivery](FS_DISPATCH_DELIVERY_REPORT.md)

### Procurement, accounting and cash

FS-21, FS-25, FS-28, FS-49, FS-73, FS-76

FS-28 matches the purchase order, material receipt, and supplier bill. The receipt updates stock through FS-08. Customer invoices come from the released dispatch and its priced packing lines, supported by FS-114 and the company weight basis in FS-65. FS-25 exports accounting vouchers to Tally and reconciles the two sides.

FS-49 brings bank receipts and payment links into FS-21 collections and credit control. Actual collections, open obligations, and expected receipts feed FS-73 cash forecasts. FS-76 checks the remaining stock, finance, and export exceptions before period close. Together these connect procurement and sales to reconciled cash and accounting records.

FS-49 statement import reports repeated unreferenced rows that were kept for Accounts review. File fingerprints and bank references protect against duplicate imports where the transaction identity is known.

### Cost, KPIs and management reporting

FS-12, FS-38, FS-74, FS-77, FS-123, FS-132, FS-133

FS-133 centralises arithmetic shared by quoting, stock, and finance. FS-12 accumulates metal, press, die, finishing, packing, and freight costs against the original quote. FS-123 allocates recorded FS-31 energy to jobs by press hours and output. The management cost feeds FS-20 margin decisions while FS-25 carries accounting vouchers.

FS-77 defines the figures, and FS-132 makes the owner dashboard, command centre, and analytics read them consistently. FS-38 gives the owner the exceptions and daily brief. FS-74 uses the same definitions for budgets and monthly MIS. Together these show what the plant earned and which jobs, materials, or operational exceptions drove the variance.

Command Center, analytics, the owner cockpit and MIS display the shared definitions beside their KPI figures. Analytics preserves the distinction between a measured zero and a rate without eligible records. Period-wide OEE still needs validated coverage from the press shifts. [Cost, KPIs and management reporting](FS_COST_KPI_REPORTING_REPORT.md)

### Dealer, customer and export service

FS-23, FS-32, FS-69, FS-85, FS-128

FS-23 uses the FS-08 ledger for dealer stock and orders. FS-69 exposes the customer's approved drawings, order status, delivery, and documents, and links payment through FS-49. FS-85 exposes the same authorised order and shipment records through a scoped API when a customer needs it.

FS-32 supplies the compliance calendar and document evidence used by factory and export operations. FS-128 connects tender and export records to quotes and orders where the business uses them. Together these give dealers and customers a consistent view of the approved commercial and delivery records.

### Events and communication

FS-13, FS-36, FS-48, FS-78, FS-86, FS-127

FS-13 records business events alongside the transaction. It can feed containment tasks from FS-11, the owner brief in FS-38, and notifications going through FS-127. FS-36 gives selected operational boards timely updates from the underlying state.

FS-86 decides recipient preferences and escalation. FS-127 delivers through the configured channels, FS-48 adds WhatsApp Business delivery, and FS-78 sends scheduled reports through the same delivery path. FS-138 supplies links that open the relevant record. The output is a trackable handoff from a business event to the person who must act.

### Shop floor operation and safety

FS-33, FS-34, FS-35, FS-59, FS-60, FS-87

FS-33 gives each station a short scan-first task. FS-34 preserves eligible capture when the network drops and syncs it back through the existing transactions. FS-35 makes the task understandable in the operator's language. FS-87 adds voice and photo capture with the privacy and security controls from FS-84 and FS-51, and can hand drafts to the assisted work in FS-50.

FS-59 brings blocked work to a supervisor, and FS-60 lets the same workforce record incidents, safety checks, and permits. FS-52 supplies the operating procedures and training. Together these let the floor record work and raise exceptions at the point they occur.

The press station keeps the current shift's work list through a network drop. Every station links to a printable bilingual guide. [Shop floor operation and safety](FS_SHOP_FLOOR_REPORT.md)

### Navigation, forms and search

FS-37, FS-39, FS-67, FS-92, FS-97, FS-98, FS-99, FS-117, FS-129, FS-130, FS-131

FS-37 gives each role a task-oriented home, and FS-97 puts the work under its business module. FS-39 supplies common interface states and density. FS-92 gives operators consistent forms, FS-98 gives consequential actions an explicit review, and FS-99 makes the forms and controls accessible.

FS-117 supplies record links and FS-131 uses them in permission-aware search. FS-129 adds the related orders, jobs, invoices, and evidence to FS-67 detail views, and FS-130 links modules into their upstream and downstream work. FS-95 keeps those panels responsive. Together these make a record findable by number and let users follow the evidence and take the permitted next action.

Packaging materials and purchase receipts now resolve through the shared registry and search index. Staff can find a receipt by the supplier's invoice reference and open the existing packaging detail page. [Navigation, forms and search](FS_NAVIGATION_WORKSTREAM_REPORT.md)

### Performance and assisted work

FS-44, FS-50, FS-94, FS-95, FS-134

FS-94 specifies the columns each screen needs. FS-134 centralises reusable, company-scoped reads, and FS-95 loads and caches panels according to how users open them. FS-44 validates those paths against a representative multi-year staging dataset.

FS-50 can use approved, permission-scoped reads for search, document drafts, and anomaly review. Any accepted changes follow FS-89 server commands and applicable FS-75 approvals. Together these give staff fast record access and assistance on top of the same evidence and rules.

## Open by workstream

As of 6 December 2026, 75 recommendations have implementation evidence, 60 have partial scope, three have external prerequisites, and FS-119 belongs to FS-08. The tracker records what remains for each recommendation, including any hosted or factory acceptance. [FABLE progress tracker](FS_PROGRESS.json)

| Workstream | Partial FS numbers | Blocked FS numbers | Open |
| --- | --- | --- | ---: |
| Release and factory pilot | 01, 03, 07, 45, 52, 108 | 02, 05 | 8 |
| Access, approvals and audit | 43, 51, 75, 79, 84, 89, 100, 118 | None | 8 |
| Database contracts and master data | 41, 46, 101, 102, 103, 104, 105, 116 | None | 8 |
| Legacy software and documentation | 91, 107, 135 | 106 | 4 |
| Demand, pricing and quotations | 22 | None | 1 |
| Planning, tooling and promises | None | None | 0 |
| Stock, ownership and locations | 08, 58, 62, 63, 64, 65, 83, 109 | None | 8 |
| Foundry, scrap and instruments | None | None | 0 |
| Press and asset performance | None | None | 0 |
| Quality, finishing and traceability | 17 | None | 1 |
| Dispatch, documents and delivery | 19, 24, 40, 70, 115, 126, 138 | None | 7 |
| Procurement, accounting and cash | None | None | 0 |
| Cost, KPIs and management reporting | 38, 77, 133 | None | 3 |
| Dealer, customer and export service | 128 | None | 1 |
| Events and communication | 78 | None | 1 |
| Shop floor operation and safety | 33, 34, 35, 87 | None | 4 |
| Navigation, forms and search | 37, 39, 92, 117, 131 | None | 5 |
| Performance and assisted work | 44, 50, 94, 134 | None | 4 |
| **Total** | **60** | **3** | **63** |

## Complete Feature Index

Each ID has one primary workstream. A dash marks an empty tracker field. The workstream description covers additional operational links from the catalogue and implementation evidence. FS-119 is listed because it has a catalogue ID. Its delivery scope belongs to FS-08.

| ID | Catalogue recommendation | Primary workstream | Recorded prerequisites | Recorded dependents |
| --- | --- | --- | --- | --- |

| FS-01 | Close the six audit P1 defects | [Release and factory pilot](#release-and-factory-pilot) | FS-06, FS-112 | - |
| FS-02 | A staging environment with one account per role | [Release and factory pilot](#release-and-factory-pilot) | - | FS-05, FS-44, FS-52, FS-88 |
| FS-03 | Continuous integration that blocks bad merges | [Release and factory pilot](#release-and-factory-pilot) | - | FS-41, FS-46, FS-108 |
| FS-04 | One release record tying commit, deployment and database together | [Release and factory pilot](#release-and-factory-pilot) | - | - |
| FS-05 | Parallel run and signed opening balances | [Release and factory pilot](#release-and-factory-pilot) | FS-02, FS-08, FS-09 | FS-88 |
| FS-06 | User lifecycle and access administration | [Access, approvals and audit](#access-approvals-and-audit) | - | FS-01 |
| FS-07 | Error monitoring and uptime alerts | [Release and factory pilot](#release-and-factory-pilot) | - | - |
| FS-08 | One stock ledger for every material | [Stock, ownership and locations](#stock-ownership-and-locations) | - | FS-05, FS-09, FS-10, FS-12, FS-18, FS-19, FS-23, FS-27, FS-29, FS-58, FS-64, FS-119, FS-120, FS-126, FS-139 |
| FS-09 | A metal mass-balance engine across the plant | [Foundry, scrap and instruments](#foundry-scrap-and-instruments) | FS-08 | FS-05 |
| FS-10 | Genealogy graph: one-click forward and backward trace | [Quality, finishing and traceability](#quality-finishing-and-traceability) | FS-08 | FS-11, FS-57, FS-122 |
| FS-11 | Recall and containment workflow | [Quality, finishing and traceability](#quality-finishing-and-traceability) | FS-10 | FS-122 |
| FS-12 | A costing spine: actual cost per job, per kg, per order | [Cost, KPIs and management reporting](#cost-kpis-and-management-reporting) | FS-08, FS-65 | FS-123 |
| FS-13 | An event backbone so modules react to each other | [Events and communication](#events-and-communication) | - | FS-48, FS-127 |
| FS-14 | Foundry: multi-lot charge sheet and specification-driven chemistry | [Foundry, scrap and instruments](#foundry-scrap-and-instruments) | FS-112 | FS-29 |
| FS-15 | Production: press-side terminal and true OEE | [Press and asset performance](#press-and-asset-performance) | FS-53 | FS-124 |
| FS-16 | Die management: life prediction and a closed correction loop | [Press and asset performance](#press-and-asset-performance) | FS-125 | - |
| FS-17 | Quality: specification master, sampling plans and certificates | [Quality, finishing and traceability](#quality-finishing-and-traceability) | - | FS-80 |
| FS-18 | Finishing and job-work: a vendor custody ledger | [Quality, finishing and traceability](#quality-finishing-and-traceability) | FS-08 | - |
| FS-19 | Packaging and dispatch: scan-to-load and weighbridge | [Dispatch, documents and delivery](#dispatch-documents-and-delivery) | FS-08, FS-115 | - |
| FS-20 | Quotations: live metal price, win/loss tracking and margin guardrails | [Demand, pricing and quotations](#demand-pricing-and-quotations) | - | FS-66 |
| FS-21 | Receivables: a collections cockpit and credit control | [Procurement, accounting and cash](#procurement-accounting-and-cash) | FS-65 | FS-73 |
| FS-22 | Systems configurator: engineering sign-off and cut optimisation | [Demand, pricing and quotations](#demand-pricing-and-quotations) | FS-65 | - |
| FS-23 | Dealer network: stock visibility and scheme management | [Dealer, customer and export service](#dealer-customer-and-export-service) | FS-08 | - |
| FS-24 | E-invoice and e-way bill generation | [Dispatch, documents and delivery](#dispatch-documents-and-delivery) | - | - |
| FS-25 | Tally / accounting bridge | [Procurement, accounting and cash](#procurement-accounting-and-cash) | - | - |
| FS-26 | A finite-capacity production scheduler | [Planning, tooling and promises](#planning-tooling-and-promises) | FS-53 | FS-27, FS-56 |
| FS-27 | Material requirements planning | [Planning, tooling and promises](#planning-tooling-and-promises) | FS-08, FS-26 | - |
| FS-28 | Procure-to-pay with three-way match | [Procurement, accounting and cash](#procurement-accounting-and-cash) | - | - |
| FS-29 | Scrap and remelt loop management | [Foundry, scrap and instruments](#foundry-scrap-and-instruments) | FS-08, FS-14 | - |
| FS-30 | Preventive maintenance and spares | [Press and asset performance](#press-and-asset-performance) | - | - |
| FS-31 | Energy and gas per tonne | [Press and asset performance](#press-and-asset-performance) | - | - |
| FS-32 | Compliance calendar and document vault | [Dealer, customer and export service](#dealer-customer-and-export-service) | - | - |
| FS-33 | Shop-floor mode: big buttons, scan first, no typing | [Shop floor operation and safety](#shop-floor-operation-and-safety) | - | FS-34, FS-35 |
| FS-34 | An installable app that works offline | [Shop floor operation and safety](#shop-floor-operation-and-safety) | FS-33 | - |
| FS-35 | Hindi and bilingual labels | [Shop floor operation and safety](#shop-floor-operation-and-safety) | FS-33 | - |
| FS-36 | Live screens without refresh | [Events and communication](#events-and-communication) | - | - |
| FS-37 | Role home pages that answer "what do I do now" | [Navigation, forms and search](#navigation-forms-and-search) | - | - |
| FS-38 | Owner cockpit and a daily WhatsApp brief | [Cost, KPIs and management reporting](#cost-kpis-and-management-reporting) | FS-77, FS-132 | - |
| FS-39 | Design-system pass: density, states and accessibility | [Navigation, forms and search](#navigation-forms-and-search) | - | - |
| FS-40 | Label and document printing that looks professional | [Dispatch, documents and delivery](#dispatch-documents-and-delivery) | - | - |
| FS-41 | Generated database types and typed RPC contracts | [Database contracts and master data](#database-contracts-and-master-data) | FS-03 | - |
| FS-42 | Structural delete protection and immutable ledgers | [Access, approvals and audit](#access-approvals-and-audit) | - | - |
| FS-43 | A policy and permission test matrix | [Access, approvals and audit](#access-approvals-and-audit) | FS-90 | FS-46, FS-101, FS-103, FS-104 |
| FS-44 | Performance at five years of data | [Performance and assisted work](#performance-and-assisted-work) | FS-02 | - |
| FS-45 | Backups, a restore drill and disaster recovery | [Release and factory pilot](#release-and-factory-pilot) | - | FS-88 |
| FS-46 | Tame the migration chain | [Database contracts and master data](#database-contracts-and-master-data) | FS-03, FS-43 | - |
| FS-47 | Machine and instrument integration | [Foundry, scrap and instruments](#foundry-scrap-and-instruments) | - | - |
| FS-48 | WhatsApp Business API, not just share links | [Events and communication](#events-and-communication) | FS-13 | - |
| FS-49 | Bank feed and payment links | [Procurement, accounting and cash](#procurement-accounting-and-cash) | - | - |
| FS-50 | AI that does real work, safely | [Performance and assisted work](#performance-and-assisted-work) | FS-89 | - |
| FS-51 | Security hardening for a real user base | [Access, approvals and audit](#access-approvals-and-audit) | - | - |
| FS-52 | Training, SOPs and in-app help | [Release and factory pilot](#release-and-factory-pilot) | FS-02 | - |
| FS-53 | Process recipe card per profile and press | [Planning, tooling and promises](#planning-tooling-and-promises) | - | FS-15, FS-26 |
| FS-54 | New-profile and new-die development pipeline | [Planning, tooling and promises](#planning-tooling-and-promises) | - | - |
| FS-55 | Press tooling beyond dies | [Planning, tooling and promises](#planning-tooling-and-promises) | - | - |
| FS-56 | Die oven and preheat control | [Planning, tooling and promises](#planning-tooling-and-promises) | FS-26 | - |
| FS-57 | Rework, re-ageing and re-finishing as first-class flows | [Quality, finishing and traceability](#quality-finishing-and-traceability) | FS-10, FS-110 | - |
| FS-58 | Customer-owned metal and conversion (tolling) account | [Stock, ownership and locations](#stock-ownership-and-locations) | FS-08 | - |
| FS-59 | Help call from the floor with response-time tracking | [Shop floor operation and safety](#shop-floor-operation-and-safety) | - | - |
| FS-60 | Safety, incidents and permits to work | [Shop floor operation and safety](#shop-floor-operation-and-safety) | - | - |
| FS-61 | Gate management for vehicles and material | [Dispatch, documents and delivery](#dispatch-documents-and-delivery) | - | - |
| FS-62 | Warehouse map, length-wise stock and ageing stock | [Stock, ownership and locations](#stock-ownership-and-locations) | - | - |
| FS-63 | Cycle counting programme | [Stock, ownership and locations](#stock-ownership-and-locations) | - | - |
| FS-64 | Offcuts, short lengths and non-standard stock | [Stock, ownership and locations](#stock-ownership-and-locations) | FS-08 | - |
| FS-65 | One unit-of-measure and weight-basis policy | [Stock, ownership and locations](#stock-ownership-and-locations) | - | FS-12, FS-21, FS-22, FS-66 |
| FS-66 | Standard-section price list and counter sales | [Demand, pricing and quotations](#demand-pricing-and-quotations) | FS-20, FS-65 | - |
| FS-67 | Order 360, Customer 360, Die 360, Profile 360 | [Navigation, forms and search](#navigation-forms-and-search) | - | - |
| FS-68 | On-time-in-full measurement and promise tracking | [Planning, tooling and promises](#planning-tooling-and-promises) | FS-77 | - |
| FS-69 | Customer portal: approvals, live tracking, reorder | [Dealer, customer and export service](#dealer-customer-and-export-service) | - | - |
| FS-70 | Customer acceptance with OTP and digital signature | [Dispatch, documents and delivery](#dispatch-documents-and-delivery) | - | - |
| FS-71 | Sales forecast and order-book analytics | [Demand, pricing and quotations](#demand-pricing-and-quotations) | - | - |
| FS-72 | Metal price exposure and back-to-back booking | [Demand, pricing and quotations](#demand-pricing-and-quotations) | - | - |
| FS-73 | Thirteen-week cash-flow forecast | [Procurement, accounting and cash](#procurement-accounting-and-cash) | FS-21 | - |
| FS-74 | Budgets and an automatic monthly MIS pack | [Cost, KPIs and management reporting](#cost-kpis-and-management-reporting) | FS-77 | - |
| FS-75 | Delegation-of-authority matrix | [Access, approvals and audit](#access-approvals-and-audit) | - | - |
| FS-76 | Period close checklist | [Procurement, accounting and cash](#procurement-accounting-and-cash) | - | - |
| FS-77 | KPI dictionary: one definition per number | [Cost, KPIs and management reporting](#cost-kpis-and-management-reporting) | - | FS-38, FS-68, FS-74, FS-132 |
| FS-78 | Scheduled reports and Excel everywhere | [Events and communication](#events-and-communication) | FS-127 | - |
| FS-79 | History tab on every record | [Access, approvals and audit](#access-approvals-and-audit) | FS-90 | - |
| FS-80 | Drawing and document revision control | [Quality, finishing and traceability](#quality-finishing-and-traceability) | FS-17 | - |
| FS-81 | Master data governance | [Database contracts and master data](#database-contracts-and-master-data) | - | - |
| FS-82 | One business-date service | [Database contracts and master data](#database-contracts-and-master-data) | - | - |
| FS-83 | Second location readiness | [Stock, ownership and locations](#stock-ownership-and-locations) | FS-137 | - |
| FS-84 | Privacy and data-retention policy | [Access, approvals and audit](#access-approvals-and-audit) | - | - |
| FS-85 | Outbound API and webhooks for large customers | [Dealer, customer and export service](#dealer-customer-and-export-service) | - | - |
| FS-86 | Notification preferences, digests and escalation ladders | [Events and communication](#events-and-communication) | FS-127 | - |
| FS-87 | Voice and photo-first capture on the floor | [Shop floor operation and safety](#shop-floor-operation-and-safety) | - | - |
| FS-88 | Go-live readiness score and setup wizard | [Release and factory pilot](#release-and-factory-pilot) | FS-02, FS-05, FS-45 | - |
| FS-89 | Move every browser-side write to the server | [Access, approvals and audit](#access-approvals-and-audit) | - | FS-50, FS-91, FS-92 |
| FS-90 | Audit entries written only by the server | [Access, approvals and audit](#access-approvals-and-audit) | - | FS-43, FS-79 |
| FS-91 | Retire or rebuild the first-generation modules | [Legacy software and documentation](#legacy-software-and-documentation) | FS-89 | - |
| FS-92 | Break up the generic record form and adopt one form library | [Navigation, forms and search](#navigation-forms-and-search) | FS-89 | - |
| FS-93 | Load the session once per request | [Access, approvals and audit](#access-approvals-and-audit) | - | - |
| FS-94 | Ask only for the columns a screen needs | [Performance and assisted work](#performance-and-assisted-work) | - | FS-134 |
| FS-95 | Streaming, lazy loading and cached reads | [Performance and assisted work](#performance-and-assisted-work) | - | - |
| FS-96 | Make the automation rule builder real or remove it | [Legacy software and documentation](#legacy-software-and-documentation) | - | - |
| FS-97 | Re-home the eight task hubs under business modules | [Navigation, forms and search](#navigation-forms-and-search) | - | - |
| FS-98 | Replace browser confirm boxes with a consequence review | [Navigation, forms and search](#navigation-forms-and-search) | - | - |
| FS-99 | Programmatic labels and automated accessibility checks | [Navigation, forms and search](#navigation-forms-and-search) | - | - |
| FS-100 | Tighten the content security policy | [Access, approvals and audit](#access-approvals-and-audit) | - | - |
| FS-101 | Trigger map and consolidation on the five core tables | [Database contracts and master data](#database-contracts-and-master-data) | FS-43 | - |
| FS-102 | Split the giant database functions | [Database contracts and master data](#database-contracts-and-master-data) | - | - |
| FS-103 | Index and policy hygiene from the advisor | [Database contracts and master data](#database-contracts-and-master-data) | FS-43 | - |
| FS-104 | Constrain status values and share one state machine | [Database contracts and master data](#database-contracts-and-master-data) | FS-43 | - |
| FS-105 | Contracts for JSON payloads | [Database contracts and master data](#database-contracts-and-master-data) | - | - |
| FS-106 | Schema diet: review 516 tables after ninety days | [Legacy software and documentation](#legacy-software-and-documentation) | - | - |
| FS-107 | One documentation home; archive the rest | [Legacy software and documentation](#legacy-software-and-documentation) | - | - |
| FS-108 | Faster, layered test suite | [Release and factory pilot](#release-and-factory-pilot) | FS-03 | - |
| FS-109 | Merge the two billet models | [Stock, ownership and locations](#stock-ownership-and-locations) | - | FS-110, FS-111 |
| FS-110 | One quality record model instead of four | [Quality, finishing and traceability](#quality-finishing-and-traceability) | FS-109, FS-111 | FS-57 |
| FS-111 | Join inspections to stock batch, die, press and heat by key | [Quality, finishing and traceability](#quality-finishing-and-traceability) | FS-109 | FS-110 |
| FS-112 | Enforce chemistry on the server with approved limits | [Foundry, scrap and instruments](#foundry-scrap-and-instruments) | - | FS-01, FS-14 |
| FS-113 | A real key from production job to order line | [Quality, finishing and traceability](#quality-finishing-and-traceability) | - | FS-129, FS-139 |
| FS-114 | Join invoice lines to packed lines | [Quality, finishing and traceability](#quality-finishing-and-traceability) | - | FS-129, FS-139 |
| FS-115 | Join weighbridge sessions to dispatches and purchases | [Dispatch, documents and delivery](#dispatch-documents-and-delivery) | - | FS-19 |
| FS-116 | Turn the important soft references into real keys | [Database contracts and master data](#database-contracts-and-master-data) | - | FS-139 |
| FS-117 | A registry for type-and-id links | [Navigation, forms and search](#navigation-forms-and-search) | - | FS-131, FS-138, FS-139 |
| FS-118 | One user identity target; names as keys, not text | [Access, approvals and audit](#access-approvals-and-audit) | - | - |
| FS-119 | Retire legacy stock structures (exact scope for FS-08) | [Stock, ownership and locations](#stock-ownership-and-locations) | FS-08 | - |
| FS-120 | One scrap lot ledger | [Foundry, scrap and instruments](#foundry-scrap-and-instruments) | FS-08 | - |
| FS-121 | Connect CRM to quotations, or remove it | [Demand, pricing and quotations](#demand-pricing-and-quotations) | - | - |
| FS-122 | Customer complaints, NCR and corrective action | [Quality, finishing and traceability](#quality-finishing-and-traceability) | FS-10, FS-11 | - |
| FS-123 | Connect energy to job costing | [Cost, KPIs and management reporting](#cost-kpis-and-management-reporting) | FS-12 | - |
| FS-124 | Connect breakdowns to the running job and downtime | [Press and asset performance](#press-and-asset-performance) | FS-15 | - |
| FS-125 | Feed Die Intelligence or remove it | [Press and asset performance](#press-and-asset-performance) | - | FS-16 |
| FS-126 | Make a scan do something | [Dispatch, documents and delivery](#dispatch-documents-and-delivery) | FS-08 | - |
| FS-127 | Deliver notifications through real channels | [Events and communication](#events-and-communication) | FS-13 | FS-78, FS-86 |
| FS-128 | Connect or hide tenders and export orders | [Dealer, customer and export service](#dealer-customer-and-export-service) | - | - |
| FS-129 | Detail pages: show the whole neighbourhood | [Navigation, forms and search](#navigation-forms-and-search) | FS-113, FS-114 | - |
| FS-130 | Give dead-end modules links in and out | [Navigation, forms and search](#navigation-forms-and-search) | - | - |
| FS-131 | Search every record type through one index | [Navigation, forms and search](#navigation-forms-and-search) | FS-117 | - |
| FS-132 | One KPI path for dashboard, command centre and analytics | [Cost, KPIs and management reporting](#cost-kpis-and-management-reporting) | FS-77 | FS-38 |
| FS-133 | Pull stray arithmetic back into the calculation library | [Cost, KPIs and management reporting](#cost-kpis-and-management-reporting) | - | - |
| FS-134 | Shared data-access functions for the hot tables | [Performance and assisted work](#performance-and-assisted-work) | FS-94 | - |
| FS-135 | Decide now on the tables nothing uses | [Legacy software and documentation](#legacy-software-and-documentation) | - | - |
| FS-136 | Remove function overloads and legacy functions | [Database contracts and master data](#database-contracts-and-master-data) | - | - |
| FS-137 | Decide what `branches` and `plant_id` are for | [Stock, ownership and locations](#stock-ownership-and-locations) | - | FS-83 |
| FS-138 | Carry the same link forward into documents and messages | [Dispatch, documents and delivery](#dispatch-documents-and-delivery) | FS-117 | - |
| FS-139 | A nightly connection-health check and a trace score | [Quality, finishing and traceability](#quality-finishing-and-traceability) | FS-08, FS-113, FS-114, FS-116, FS-117 | - |
