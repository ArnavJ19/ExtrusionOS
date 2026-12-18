# 17 — KPI dictionary

Generated from `lib/kpi/dictionary.ts` by `scripts/kpi/dictionary-doc.mjs`. Do not edit by hand.

Each KPI is defined once. Where it is computed is its engine; a figure measured on less of its population than its
minimum coverage is reported as not reliable, never as a number. Money figures are shown to owner, admin and accounts only.

## Sales

### RFQ conversion (`rfq_conversion`)

| Field | Value |
| --- | --- |
| Definition | Share of customer enquiries (RFQs) received in the period whose quotation became an order. |
| Formula | Enquiries whose linked quotation is converted to an order ÷ enquiries received |
| Unit | % (higher is better) |
| Source records | quote_enquiries, quotes |
| Inclusion | Enquiries created in the period, quoted or not |
| Exclusion | Draft enquiries still being entered |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (enquiry received date); the cohort matures as quotations convert |
| Business owner | Sales manager |
| Required evidence | Enquiry register with its linked quotation |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Sales |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/quotes/enquiries` |

### Quotation turnaround (`quotation_turnaround`)

| Field | Value |
| --- | --- |
| Definition | Median time from creating a quotation to sending it to the customer. |
| Formula | Median of (sent at − created at) in hours |
| Unit | hours (lower is better) |
| Source records | quotes |
| Inclusion | Quotations sent in the period |
| Exclusion | Deleted quotations; quotations never sent |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (sent date) |
| Business owner | Sales manager |
| Required evidence | Quotation creation and send timestamps |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Sales |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/quotes/database` |

### Quotation value (`quotation_value`)

| Field | Value |
| --- | --- |
| Definition | Value before GST of quotations sent to customers in the period. |
| Formula | Σ total before GST of quotations sent |
| Unit | INR (higher is better) |
| Source records | quotes |
| Inclusion | Quotations sent in the period, any later outcome |
| Exclusion | Deleted, draft and internal-review quotations |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (sent date) |
| Business owner | Sales manager |
| Required evidence | Sent quotation documents |
| Missing data | Zero when nothing was sent; this is a flow, not a ratio |
| Calculation version | P18.1 |
| Department | Sales |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/quotes/database` |

### Quotation conversion (`quote_win_rate`)

| Field | Value |
| --- | --- |
| Definition | Quotations converted to an order out of quotations past internal review, dated in the period. |
| Formula | Converted quotations ÷ quotations past internal review |
| Unit | % (higher is better) |
| Source records | quotes |
| Inclusion | Quotations dated in the period (quote date, else creation date) beyond draft and internal review |
| Exclusion | Deleted quotations; drafts; quotations in internal review |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (quote date); the cohort matures later |
| Business owner | Sales manager |
| Required evidence | Quotation status history |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | FS77.1 |
| Department | Sales |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/quotes` |

### Order intake (`order_intake`)

| Field | Value |
| --- | --- |
| Definition | Value of orders booked in the period. Bookings are separate from invoices and cash. |
| Formula | Σ order value |
| Unit | INR (higher is better) |
| Source records | orders |
| Inclusion | Orders dated in the period |
| Exclusion | Cancelled and deleted orders |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (order date) |
| Business owner | Sales manager |
| Required evidence | Order acknowledgements |
| Missing data | Zero when nothing was booked |
| Calculation version | FS77.1 |
| Department | Sales |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/orders/database` |

### Contribution margin (`contribution_margin`)

| Field | Value |
| --- | --- |
| Definition | Contribution (revenue less metal, finishing, packing and freight) as a share of revenue, over jobs completed in the period with actual cost evidence. |
| Formula | Σ contribution ÷ Σ revenue of evidenced jobs |
| Unit | % (higher is better) |
| Source records | production_jobs, job costing (private.p11_profit) |
| Inclusion | Completed jobs with actual costing evidence |
| Exclusion | Jobs with estimated or missing cost components |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (job completion date) |
| Business owner | Owner |
| Required evidence | Actual job costing for every job in scope |
| Missing data | Not reliable below 95 % of jobs evidenced; the evidenced share is shown (minimum coverage 95 %) |
| Calculation version | P18.1 |
| Department | Sales (money: owner, admin, accounts) |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/insights/costing/profit/by` |

### Follow-up compliance (`followup_compliance`)

| Field | Value |
| --- | --- |
| Definition | Quotation follow-up steps done on or before their due date. |
| Formula | Steps done by their due date ÷ steps due |
| Unit | % (higher is better) |
| Source records | quote_followup_steps |
| Inclusion | Follow-up steps due in the period |
| Exclusion | Steps stopped because the quotation closed |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (due date) |
| Business owner | Sales manager |
| Required evidence | Follow-up step results with time and person |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Sales |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/quotes/follow-ups` |

### Customer retention (`customer_retention`)

| Field | Value |
| --- | --- |
| Definition | Customers who ordered in the twelve months before last year and ordered again in the last twelve months. |
| Formula | Customers with orders in both windows ÷ customers with orders in the earlier window |
| Unit | % (higher is better) |
| Source records | orders, customers |
| Inclusion | Customers with a non-cancelled order in the earlier twelve-month window |
| Exclusion | Deleted customers; cancelled orders |
| Time basis | Two trailing twelve-month windows ending on the period end |
| Business owner | Sales manager |
| Required evidence | Order history per customer |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Sales |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/customers` |

### Lost business (`lost_business`)

| Field | Value |
| --- | --- |
| Definition | Value before GST of quotations the customer rejected or let expire in the period. |
| Formula | Σ total before GST of rejected or expired quotations |
| Unit | INR (lower is better) |
| Source records | quotes |
| Inclusion | Quotations rejected (decision date) or expired (validity date) in the period |
| Exclusion | Deleted quotations |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (decision or expiry date) |
| Business owner | Sales manager |
| Required evidence | Customer decision or lapse of validity |
| Missing data | Zero when nothing was lost |
| Calculation version | P18.1 |
| Department | Sales |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/quotes/database` |

### Orders received (`orders_created`)

| Field | Value |
| --- | --- |
| Definition | Orders dated in the period. |
| Formula | Count |
| Unit | count (higher is better) |
| Source records | orders |
| Inclusion | Orders dated in the period |
| Exclusion | Cancelled and deleted orders |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (order date) |
| Business owner | Sales manager |
| Required evidence | Order acknowledgements |
| Missing data | Zero when none |
| Calculation version | WS1030.1 |
| Department | Sales |
| Computed by | public.get_kpi_workspace |
| Drill-down | `/orders/database` |

### Issued quotation cohort (`quotes_issued`)

| Field | Value |
| --- | --- |
| Definition | Quotations dated in the period past draft and internal review. |
| Formula | Count |
| Unit | count (no better direction) |
| Source records | quotes |
| Inclusion | Quotations dated in the period |
| Exclusion | Deleted, draft and internal-review quotations |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (quote date) |
| Business owner | Sales manager |
| Required evidence | Quotation register |
| Missing data | Zero when none |
| Calculation version | WS1030.1 |
| Department | Sales |
| Computed by | public.get_kpi_workspace |
| Drill-down | `/quotes/database` |

### Active orders (`active_orders`)

| Field | Value |
| --- | --- |
| Definition | Orders outside delivered, closed and cancelled stages. |
| Formula | Count |
| Unit | count (no better direction) |
| Source records | orders |
| Inclusion | Undeleted orders |
| Exclusion | Delivered, closed and cancelled |
| Time basis | Current balance at the time of reading; a past period does not reconstruct it |
| Business owner | Sales manager |
| Required evidence | Order stage |
| Missing data | Zero when none |
| Calculation version | WS1030.1 |
| Department | Sales |
| Computed by | public.get_kpi_workspace |
| Drill-down | `/orders` |

### Delayed orders (`delayed_orders`)

| Field | Value |
| --- | --- |
| Definition | Active orders whose expected dispatch date is before today. |
| Formula | Count |
| Unit | count (lower is better) |
| Source records | orders |
| Inclusion | Active orders with a promised date |
| Exclusion | Orders without a promised date |
| Time basis | Current balance at the time of reading; a past period does not reconstruct it |
| Business owner | Sales manager |
| Required evidence | Expected dispatch date |
| Missing data | Zero when none |
| Calculation version | WS1030.1 |
| Department | Sales |
| Computed by | public.get_kpi_workspace |
| Drill-down | `/orders` |

## Foundry

### Cast recovery (`cast_recovery`)

| Field | Value |
| --- | --- |
| Definition | Measured good billet weight as a share of the furnace charge, over cast results recorded in the period. |
| Formula | Σ measured good billet kg ÷ Σ charged kg |
| Unit | % (higher is better) |
| Source records | foundry_cast_results |
| Inclusion | Cast results recorded in the period with a charge weight |
| Exclusion | Casts without a measured good weight (they lower the coverage) |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (cast result recorded) |
| Business owner | Foundry in-charge |
| Required evidence | Weighbridge or scale reading of good billets |
| Missing data | Not reliable below 95 % of casts weighed (minimum coverage 95 %) |
| Calculation version | P18.1 |
| Department | Foundry |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/foundry` |

### Chemistry first-pass acceptance (`chemistry_first_pass`)

| Field | Value |
| --- | --- |
| Definition | Heats whose first spectrometer test passed without a retest or concession. |
| Formula | Heats with a first test result of pass ÷ heats tested |
| Unit | % (higher is better) |
| Source records | foundry_chemistry_tests |
| Inclusion | Heats whose first test fell in the period |
| Exclusion | Heats never tested |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (first test date) |
| Business owner | Foundry in-charge |
| Required evidence | Spectrometer result per heat |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Foundry |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/foundry` |

### Dross generation (`dross_generation`)

| Field | Value |
| --- | --- |
| Definition | Dross weighed out as a share of the furnace charge. |
| Formula | Σ dross kg ÷ Σ charged kg |
| Unit | % (lower is better) |
| Source records | foundry_cast_results |
| Inclusion | Cast results recorded in the period with a charge weight |
| Exclusion | Casts without a dross weight (they lower the coverage) |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (cast result recorded) |
| Business owner | Foundry in-charge |
| Required evidence | Weighed dross lot |
| Missing data | Not reliable below 95 % of casts with dross weighed (minimum coverage 95 %) |
| Calculation version | P18.1 |
| Department | Foundry |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/foundry` |

### Foundry energy per kg (`foundry_energy_per_kg`)

| Field | Value |
| --- | --- |
| Definition | Electricity used by melting, divided by the throughput recorded on the same meter periods. |
| Formula | Σ (closing − opening) kWh ÷ Σ throughput kg, melting stage |
| Unit | kWh/kg (lower is better) |
| Source records | asset_meter_periods |
| Inclusion | Electricity meter periods of the melting stage ending in the period |
| Exclusion | Natural gas; periods without throughput (they lower the coverage) |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (meter period end) |
| Business owner | Foundry in-charge |
| Required evidence | Meter opening and closing readings with throughput reference |
| Missing data | Not reliable below 95 % of periods with throughput (minimum coverage 95 %) |
| Calculation version | P18.1 |
| Department | Foundry |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/production/energy` |

### Billet cost per kg (`billet_cost`)

| Field | Value |
| --- | --- |
| Definition | Net cost of heats finalised in the period (metal, additions and conversion less reject and dross credits) per accepted billet kg. |
| Formula | Σ net heat cost ÷ Σ accepted kg |
| Unit | INR/kg (lower is better) |
| Source records | foundry_heat_costs |
| Inclusion | Heat costs finalised in the period |
| Exclusion | Heats not yet finalised |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (finalised date) |
| Business owner | Accounts head |
| Required evidence | Finalised heat cost with priced inputs |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Foundry (money: owner, admin, accounts) |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/foundry/costing` |

### Unexplained metal (`metal_reconciliation`)

| Field | Value |
| --- | --- |
| Definition | Metal that the cast weighing could not account for (charge less good, rejected, dross and melt loss), as a share of the charge. |
| Formula | Σ \|unexplained kg\| ÷ Σ charged kg |
| Unit | % (lower is better) |
| Source records | foundry_cast_results |
| Inclusion | Cast results recorded in the period with a reconciliation |
| Exclusion | Casts recorded before reconciliation was captured (they lower the coverage) |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (cast result recorded) |
| Business owner | Foundry in-charge |
| Required evidence | Cast reconciliation with weighing reference |
| Missing data | Not reliable below 95 % of casts reconciled (minimum coverage 95 %) |
| Calculation version | P18.1 |
| Department | Foundry |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/foundry` |

### Melt loss per cast (`melt_loss_kg`)

| Field | Value |
| --- | --- |
| Definition | Furnace charge kg − measured good billet kg − rejected billet kg, for one cast result. |
| Formula | charged − good − rejected |
| Unit | kg (lower is better) |
| Source records | foundry_cast_results |
| Inclusion | One cast result |
| Exclusion | Batches without a cast result |
| Time basis | Per cast |
| Business owner | Foundry in-charge |
| Required evidence | Cast weighing |
| Missing data | Not shown until the cast is weighed |
| Calculation version | AP44.1 |
| Department | Foundry |
| Computed by | Computed per record on its page |
| Drill-down | `/foundry` |

## Production

### OEE (`oee`)

| Field | Value |
| --- | --- |
| Definition | Overall equipment effectiveness of the presses: availability × performance × quality. |
| Formula | availability × performance × quality ÷ 10,000 |
| Unit | % (higher is better) |
| Source records | press_run_segments, factory_shift_capacities, production_jobs, quality_inspections |
| Inclusion | Presses with planned shifts in the period |
| Exclusion | Non-press machines |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period |
| Business owner | Production manager |
| Required evidence | Press run segments for every completed job, shift calendar per press, QC decisions |
| Missing data | Reported only when all three factors are measured; otherwise the weakest factor's status (minimum coverage 95 %) |
| Calculation version | P18.1 |
| Department | Production |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/insights/kpis` |

### Availability (`oee_availability`)

| Field | Value |
| --- | --- |
| Definition | Press run time as a share of planned production time. |
| Formula | Σ run hours of press run segments, less recorded press stops and breakdowns, ÷ Σ planned shift hours of the same presses |
| Unit | % (higher is better) |
| Source records | press_run_segments, factory_shift_capacities, factory_calendar_exceptions |
| Inclusion | Run segments overlapping the period (clipped to it); shift hours of presses that ran, per weekday, less holiday and shutdown days |
| Exclusion | Open segments; presses without a shift calendar |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period |
| Business owner | Production manager |
| Required evidence | Run segment start and stop per job; shift calendar per press |
| Missing data | Not reliable below 95 % of completed press kg covered by run segments (minimum coverage 95 %) |
| Calculation version | P18.1 |
| Department | Production |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/production/wall` |

### Performance (`oee_performance`)

| Field | Value |
| --- | --- |
| Definition | Actual output against the approved standard rate for the time run. |
| Formula | Σ actual kg ÷ Σ (productive run hours × standard kg per hour) |
| Unit | % (higher is better) |
| Source records | press_run_segments, press_stops, breakdown_logs, production_jobs |
| Inclusion | Jobs completed in the period whose segments are all closed and carry a standard rate |
| Exclusion | Jobs without run segments or a standard rate (they lower the coverage); stop and breakdown time |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (job completion date) |
| Business owner | Production manager |
| Required evidence | Approved recipe standard rate on every segment |
| Missing data | Not reliable below 95 % of completed press kg covered by run segments (minimum coverage 95 %) |
| Calculation version | P18.1 |
| Department | Production |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/production/wall` |

### Quality rate (`oee_quality`)

| Field | Value |
| --- | --- |
| Definition | Good output (output less QC-rejected kg) as a share of output, over jobs completed in the period. |
| Formula | (Σ actual kg − Σ rejected kg) ÷ Σ actual kg |
| Unit | % (higher is better) |
| Source records | production_jobs, quality_inspections |
| Inclusion | Jobs completed in the period |
| Exclusion | Accepted rework |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (job completion date) |
| Business owner | Quality head |
| Required evidence | QC decisions with checked kg |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | FS77.1 |
| Department | Production |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/insights/kpis` |

### Kg per press-hour (`kg_per_press_hour`)

| Field | Value |
| --- | --- |
| Definition | Output of completed jobs per hour the press actually ran them. |
| Formula | Σ actual kg ÷ Σ productive run hours (segments less stops and breakdowns), jobs with closed, rated run segments |
| Unit | kg/h (higher is better) |
| Source records | press_run_segments, press_stops, breakdown_logs, production_jobs |
| Inclusion | Jobs completed in the period whose segments are all closed |
| Exclusion | Jobs without run segments (they lower the coverage) |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (job completion date) |
| Business owner | Production manager |
| Required evidence | Run segments per job |
| Missing data | Not reliable below 95 % of completed press kg covered (minimum coverage 95 %) |
| Calculation version | P18.1 |
| Department | Production |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/production/wall` |

### Recovery (`recovery`)

| Field | Value |
| --- | --- |
| Definition | Good output (output less QC-rejected kg) per kg of billet issued, over completed jobs. |
| Formula | (Σ actual kg − Σ rejected kg) ÷ Σ billet input kg (measured weight, else theoretical) |
| Unit | % (higher is better) |
| Source records | production_jobs, foundry_billets, quality_inspections |
| Inclusion | Jobs completed in the period |
| Exclusion | None: any completed job without billet input makes the period not captured |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (job completion date) |
| Business owner | Production manager |
| Required evidence | Billets issued to each job; QC decisions |
| Missing data | Not captured while any completed job lacks billet input (EXOS-AUD-014) |
| Calculation version | FS77.1 |
| Department | Production |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/insights/kpis` |

### Process scrap (`process_scrap_percent`)

| Field | Value |
| --- | --- |
| Definition | Process scrap recorded on completed jobs per kg of billet issued to them. |
| Formula | Σ process scrap kg ÷ Σ billet input kg |
| Unit | % (lower is better) |
| Source records | production_scrap_lines, foundry_billets |
| Inclusion | Completed jobs with billet input |
| Exclusion | Jobs without billet input |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (job completion date) |
| Business owner | Production manager |
| Required evidence | Scrap lines per job |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | FS77.1 |
| Department | Production |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/insights/kpis` |

### Scrap posted (`scrap_kg`)

| Field | Value |
| --- | --- |
| Definition | Weight of scrap postings in the period. |
| Formula | Σ scrap record kg |
| Unit | kg (lower is better) |
| Source records | scrap_records, scrap_record_reversals |
| Inclusion | Scrap records created in the period |
| Exclusion | Reversed postings |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (posting date) |
| Business owner | Production manager |
| Required evidence | Scrap posting with weight |
| Missing data | Zero when nothing was posted |
| Calculation version | FS77.1 |
| Department | Production |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/production/scrap` |

### Breakdown downtime (`breakdown_downtime_hours`)

| Field | Value |
| --- | --- |
| Definition | Machine hours lost to recorded breakdowns that started in the period. |
| Formula | Σ (end − start), else minutes entered, else open breakdowns to the period end, ÷ 60 |
| Unit | hours (lower is better) |
| Source records | breakdown_logs |
| Inclusion | Breakdowns of registered machines starting in the period |
| Exclusion | Breakdowns not linked to a machine |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (breakdown start) |
| Business owner | Maintenance in-charge |
| Required evidence | Breakdown log with start and end |
| Missing data | Zero when no breakdown was logged |
| Calculation version | P18.1 |
| Department | Production |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/maintenance` |

### Schedule adherence (`schedule_adherence`)

| Field | Value |
| --- | --- |
| Definition | Jobs completed on or before their planned date out of jobs planned for the period. |
| Formula | Jobs completed by their planned date ÷ jobs planned in the period up to today |
| Unit | % (higher is better) |
| Source records | production_jobs |
| Inclusion | Jobs with a planned date in the period and not after today |
| Exclusion | Cancelled jobs |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (planned date) |
| Business owner | Production manager |
| Required evidence | Planned date and completion time per job |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Production |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/production/capacity` |

### Capacity utilisation (`capacity_utilisation`)

| Field | Value |
| --- | --- |
| Definition | Completed kg as a share of the shift capacity in kg for the days of the period. |
| Formula | Σ completed kg ÷ Σ shift capacity kg (per weekday, less holiday and shutdown days) |
| Unit | % (higher is better) |
| Source records | production_jobs, factory_shift_capacities, factory_calendar_exceptions |
| Inclusion | Jobs completed in the period; shift capacities of all machines |
| Exclusion | Holiday and shutdown days |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period |
| Business owner | Production manager |
| Required evidence | Shift capacity per machine and weekday |
| Missing data | Not captured until shift capacities are entered |
| Calculation version | P18.1 |
| Department | Production |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/production/capacity` |

### Planned production (`production_planned_kg`)

| Field | Value |
| --- | --- |
| Definition | Planned kg of jobs whose planned date is in the period. |
| Formula | Σ planned kg |
| Unit | kg (no better direction) |
| Source records | production_jobs |
| Inclusion | Jobs planned in the period |
| Exclusion | Cancelled jobs |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (planned date) |
| Business owner | Production manager |
| Required evidence | Production plan |
| Missing data | Jobs without a planned kg add nothing; the KPI workspace marks the total incomplete |
| Calculation version | FS77.1 |
| Department | Production |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/production/capacity` |

### Completed production (`production_completed_kg`)

| Field | Value |
| --- | --- |
| Definition | Actual kg of jobs completed in the period (throughput). |
| Formula | Σ actual kg |
| Unit | kg (higher is better) |
| Source records | production_jobs |
| Inclusion | Jobs completed in the period |
| Exclusion | Jobs not completed |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (completion date) |
| Business owner | Production manager |
| Required evidence | Recorded actual kg per job |
| Missing data | Jobs without actual kg add nothing; the KPI workspace marks the total incomplete |
| Calculation version | FS77.1 |
| Department | Production |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/production/database` |

### Plan attainment (`plan_attainment`)

| Field | Value |
| --- | --- |
| Definition | Actual kg completed by the period end from jobs planned in that period, divided by their planned kg. On a job page: that job's actual ÷ planned kg. |
| Formula | Σ actual kg of same-cohort jobs completed by the period end ÷ Σ their planned kg |
| Unit | % (higher is better) |
| Source records | production_jobs |
| Inclusion | Jobs planned in the period |
| Exclusion | Cancelled jobs |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (planned date) |
| Business owner | Production manager |
| Required evidence | Plan and completion per job |
| Missing data | No rate for a zero plan; incomplete when a job lacks planned or actual kg |
| Calculation version | WS1030.1 |
| Department | Production |
| Computed by | public.get_kpi_workspace |
| Drill-down | `/production/capacity` |

### Press energy per tonne (`kwh_per_tonne`)

| Field | Value |
| --- | --- |
| Definition | Electricity readings dated in the period per tonne completed in the period. |
| Formula | Σ electricity kWh ÷ completed tonnes |
| Unit | kWh/t (lower is better) |
| Source records | energy_readings, production_jobs |
| Inclusion | Electricity readings in the period |
| Exclusion | Gas and diesel |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period |
| Business owner | Production manager |
| Required evidence | Energy meter readings |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | FS77.1 |
| Department | Production |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/insights/kpis` |

### Die life (`die_life_kg`)

| Field | Value |
| --- | --- |
| Definition | Median kg produced by the dies retired (status dead), with the number of dies stated. |
| Formula | Median of total production kg of dead dies |
| Unit | kg (higher is better) |
| Source records | dies |
| Inclusion | Dead dies with recorded production |
| Exclusion | Dies without recorded production |
| Time basis | All retired dies to date |
| Business owner | Die shop in-charge |
| Required evidence | Die production history |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | FS77.1 |
| Department | Production |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/dies/life` |

### Jobs on hold (`held_jobs`)

| Field | Value |
| --- | --- |
| Definition | Production jobs recorded as on hold now. |
| Formula | Count of jobs on hold |
| Unit | count (lower is better) |
| Source records | production_jobs |
| Inclusion | Jobs with status on hold |
| Exclusion | — |
| Time basis | Current balance at the time of reading; a past period does not reconstruct it |
| Business owner | Production manager |
| Required evidence | Job status |
| Missing data | Zero when none |
| Calculation version | WS1030.1 |
| Department | Production |
| Computed by | public.get_kpi_workspace |
| Drill-down | `/production` |

### Recorded machine runtime (`runtime_hours`)

| Field | Value |
| --- | --- |
| Definition | Runtime hours of closed machine meter runs stopped in the period. Not scheduled utilisation or OEE. |
| Formula | Σ runtime seconds ÷ 3600 |
| Unit | hours (no better direction) |
| Source records | machine_usage_runs |
| Inclusion | Closed runs stopped in the period |
| Exclusion | Open runs |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (stop date) |
| Business owner | Production manager |
| Required evidence | Machine usage runs |
| Missing data | Not captured without a closed run |
| Calculation version | WS1030.1 |
| Department | Production |
| Computed by | public.get_kpi_workspace |
| Drill-down | `/production/usage` |

### Recorded machine waiting (meter pauses) (`meter_paused_hours`)

| Field | Value |
| --- | --- |
| Definition | Paused hours of closed machine meter runs stopped in the period. Different from breakdown downtime. |
| Formula | Σ paused seconds ÷ 3600 |
| Unit | hours (lower is better) |
| Source records | machine_usage_runs |
| Inclusion | Closed runs stopped in the period |
| Exclusion | Open runs |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (stop date) |
| Business owner | Production manager |
| Required evidence | Machine usage runs |
| Missing data | Not captured without a closed run |
| Calculation version | WS1030.1 |
| Department | Production |
| Computed by | public.get_kpi_workspace |
| Drill-down | `/production/usage` |

### Measured machine energy (`energy_kwh`)

| Field | Value |
| --- | --- |
| Definition | Verified kWh of closed machine meter runs stopped in the period. |
| Formula | Σ energy used |
| Unit | kWh (no better direction) |
| Source records | machine_usage_runs |
| Inclusion | Closed runs stopped in the period |
| Exclusion | Open runs |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (stop date) |
| Business owner | Production manager |
| Required evidence | Machine usage runs |
| Missing data | Not captured without a closed run |
| Calculation version | WS1030.1 |
| Department | Production |
| Computed by | public.get_kpi_workspace |
| Drill-down | `/production/usage` |

### Unclosed meter runs (`open_meter_runs`)

| Field | Value |
| --- | --- |
| Definition | Machine meter runs still running, paused or awaiting review. |
| Formula | Count |
| Unit | count (lower is better) |
| Source records | machine_usage_runs |
| Inclusion | Runs not closed |
| Exclusion | — |
| Time basis | Current balance at the time of reading; a past period does not reconstruct it |
| Business owner | Production manager |
| Required evidence | Machine usage runs |
| Missing data | Zero when none |
| Calculation version | WS1030.1 |
| Department | Production |
| Computed by | public.get_kpi_workspace |
| Drill-down | `/production/usage` |

### Recoverable scrap (`recoverable_scrap_kg`)

| Field | Value |
| --- | --- |
| Definition | Weight of production scrap lines marked recoverable (butt end, front/back end, saw cut, rejects). |
| Formula | Σ recoverable scrap kg |
| Unit | kg (no better direction) |
| Source records | production_scrap_lines |
| Inclusion | Recoverable scrap lines |
| Exclusion | Unrecoverable loss and unclassified scrap |
| Time basis | Analytics trend months |
| Business owner | Production manager |
| Required evidence | Scrap lines per job |
| Missing data | Zero when none |
| Calculation version | AP44.1 |
| Department | Production |
| Computed by | Computed per record on its page |
| Drill-down | `/analytics` |

### Die usage (`die_usage`)

| Field | Value |
| --- | --- |
| Definition | Opening (pre-system) kg plus completed actual kg of the die's jobs. |
| Formula | opening kg + Σ completed actual kg |
| Unit | kg (no better direction) |
| Source records | dies, production_jobs |
| Inclusion | One die |
| Exclusion | Manual edits (only owner/admin change the opening balance) |
| Time basis | Since the die was registered |
| Business owner | Die shop in-charge |
| Required evidence | Completed jobs on the die |
| Missing data | Opening balance shown as entered |
| Calculation version | AP44.1 |
| Department | Production |
| Computed by | Computed per record on its page |
| Drill-down | `/dies` |

## Quality

### First-pass yield (`first_pass_yield`)

| Field | Value |
| --- | --- |
| Definition | Completed jobs whose first QC decision was approval, without rework or rejection first. |
| Formula | Jobs whose earliest decision is approved ÷ completed jobs with a QC decision |
| Unit | % (higher is better) |
| Source records | quality_inspections, production_jobs |
| Inclusion | Jobs completed in the period |
| Exclusion | Jobs never inspected (they lower the coverage) |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (job completion date) |
| Business owner | Quality head |
| Required evidence | QC decision history per job |
| Missing data | Not reliable below 95 % of completed jobs inspected (minimum coverage 95 %) |
| Calculation version | P18.1 |
| Department | Quality |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/quality` |

### Rejection rate (`rejection_rate`)

| Field | Value |
| --- | --- |
| Definition | Checked kg rejected as a share of checked kg. |
| Formula | Σ checked kg of rejected decisions ÷ Σ checked kg of decided inspections |
| Unit | % (lower is better) |
| Source records | quality_inspections |
| Inclusion | Approved, rejected and rework decisions dated in the period with a checked kg |
| Exclusion | Pending inspections |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (inspection date) |
| Business owner | Quality head |
| Required evidence | Inspection with checked kg |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Quality |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/quality` |

### QC decision pass rate (`quality_pass`)

| Field | Value |
| --- | --- |
| Definition | Approved inspection decisions out of approved, rejected and rework decisions dated in the period. Count-based; not first-pass yield. |
| Formula | Approved ÷ (approved + rejected + rework) |
| Unit | % (higher is better) |
| Source records | quality_inspections |
| Inclusion | Decisions dated in the period |
| Exclusion | Pending inspections |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (inspection date) |
| Business owner | Quality head |
| Required evidence | Inspection decisions |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | WS1030.1 |
| Department | Quality |
| Computed by | public.get_kpi_workspace |
| Drill-down | `/quality` |

### Process capability (`process_capability`)

| Field | Value |
| --- | --- |
| Definition | SPC characteristics whose Cpk is at least 1.33, out of characteristics with enough readings to judge. |
| Formula | Characteristics with Cpk ≥ 1.33 ÷ characteristics with ≥ 25 readings and both limits |
| Unit | % (higher is better) |
| Source records | SPC plan items and readings (private.ap8_spc_chart) |
| Inclusion | Every SPC characteristic and subgroup with 25 or more readings |
| Exclusion | Characteristics with fewer readings or a one-sided limit |
| Time basis | All readings on each chart to date |
| Business owner | Quality head |
| Required evidence | SPC readings against the inspection plan |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Quality |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/quality/spc` |

### Customer complaints (`complaints`)

| Field | Value |
| --- | --- |
| Definition | Customer complaints logged in the period. |
| Formula | Count |
| Unit | count (lower is better) |
| Source records | customer_complaints |
| Inclusion | Complaints logged in the period |
| Exclusion | Complaints rejected as invalid or withdrawn |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (logged date) |
| Business owner | Quality head |
| Required evidence | Complaint register |
| Missing data | Zero when none |
| Calculation version | P18.1 |
| Department | Quality |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/quality/complaints` |

### Rework decisions (`rework_decisions`)

| Field | Value |
| --- | --- |
| Definition | Inspection decisions marked rework, dated in the period. |
| Formula | Count |
| Unit | count (lower is better) |
| Source records | quality_inspections |
| Inclusion | Inspections dated in the period with status rework |
| Exclusion | — |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (inspection date); later dispositions can change the cohort |
| Business owner | Quality head |
| Required evidence | Inspection decisions |
| Missing data | Zero when none |
| Calculation version | P18.1 |
| Department | Quality |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/quality` |

### NCR closure time (`ncr_closure_days`)

| Field | Value |
| --- | --- |
| Definition | Median days from raising to closing a non-conformance report, over NCRs closed in the period. |
| Formula | Median of (closed at − created at) in days |
| Unit | days (lower is better) |
| Source records | quality_ncrs |
| Inclusion | NCRs closed in the period |
| Exclusion | Dismissed NCRs |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (closed date) |
| Business owner | Quality head |
| Required evidence | NCR with cause and action |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Quality |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/quality/ncr` |

### Traceability completeness (`traceability_completeness`)

| Field | Value |
| --- | --- |
| Definition | Completed jobs traceable to the billet heat they were pressed from. |
| Formula | Completed jobs with issued billets from a heat-numbered batch ÷ completed jobs |
| Unit | % (higher is better) |
| Source records | production_jobs, foundry_billets, foundry_batches |
| Inclusion | Jobs completed in the period |
| Exclusion | — |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (job completion date) |
| Business owner | Quality head |
| Required evidence | Billet issue to job and heat number on the batch |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Quality |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/quality/trace` |

### QC-rejected kg (`qc_rejected_kg`)

| Field | Value |
| --- | --- |
| Definition | Kg on rejected inspections of jobs completed in the period. |
| Formula | Σ checked kg of rejected inspections |
| Unit | kg (lower is better) |
| Source records | quality_inspections |
| Inclusion | Jobs completed in the period |
| Exclusion | Rework that was accepted |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (job completion date) |
| Business owner | Quality head |
| Required evidence | Inspection decisions |
| Missing data | Zero when none |
| Calculation version | FS77.1 |
| Department | Quality |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/insights/kpis` |

## Maintenance

### MTBF (`mtbf_hours`)

| Field | Value |
| --- | --- |
| Definition | Mean calendar hours between breakdowns of machines that broke down, less recorded downtime. |
| Formula | (machines with a breakdown × period hours − downtime hours) ÷ breakdowns |
| Unit | hours (higher is better) |
| Source records | breakdown_logs |
| Inclusion | Breakdowns of registered machines starting in the period |
| Exclusion | Breakdowns not linked to a machine |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (calendar hours) |
| Business owner | Maintenance in-charge |
| Required evidence | Breakdown log per machine |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Maintenance |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/maintenance/reliability` |

### MTTR (`mttr_hours`)

| Field | Value |
| --- | --- |
| Definition | Mean hours from breakdown start to repair, over breakdowns repaired. |
| Formula | Mean of (end − start) hours |
| Unit | hours (lower is better) |
| Source records | breakdown_logs |
| Inclusion | Breakdowns starting in the period with an end time |
| Exclusion | Open breakdowns |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (breakdown start) |
| Business owner | Maintenance in-charge |
| Required evidence | Breakdown start and end |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Maintenance |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/maintenance/reliability` |

### Preventive maintenance compliance (`pm_compliance`)

| Field | Value |
| --- | --- |
| Definition | Preventive work orders done within their window. |
| Formula | PM work orders done by their window end ÷ PM work orders whose window ended in the period |
| Unit | % (higher is better) |
| Source records | pm_work_orders |
| Inclusion | PM work orders whose window ended in the period |
| Exclusion | Dismissed work orders |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (window end) |
| Business owner | Maintenance in-charge |
| Required evidence | PM completion with checklist |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Maintenance |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/maintenance` |

### Breakdown frequency (`breakdown_count`)

| Field | Value |
| --- | --- |
| Definition | Breakdowns of registered machines that started in the period. |
| Formula | Count |
| Unit | count (lower is better) |
| Source records | breakdown_logs |
| Inclusion | Breakdowns starting in the period |
| Exclusion | Breakdowns not linked to a machine |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (breakdown start) |
| Business owner | Maintenance in-charge |
| Required evidence | Breakdown log |
| Missing data | Zero when none |
| Calculation version | P18.1 |
| Department | Maintenance |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/maintenance` |

### Maintenance cost (`maintenance_cost`)

| Field | Value |
| --- | --- |
| Definition | Breakdown repair cost plus labour and external cost of maintenance work orders completed in the period. |
| Formula | Σ breakdown cost + Σ (labour hours × rate + external cost) |
| Unit | INR (lower is better) |
| Source records | breakdown_logs, maintenance_work_orders |
| Inclusion | Breakdowns starting and work orders completed in the period |
| Exclusion | Spare parts drawn from stock (valued in inventory) |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period |
| Business owner | Maintenance in-charge |
| Required evidence | Breakdown bills and work-order labour |
| Missing data | Zero when none |
| Calculation version | P18.1 |
| Department | Maintenance (money: owner, admin, accounts) |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/maintenance` |

## Inventory

### Stock accuracy (`stock_accuracy`)

| Field | Value |
| --- | --- |
| Definition | Cycle-count lines that matched the system without change. |
| Formula | Lines matched or with no change ÷ lines counted |
| Unit | % (higher is better) |
| Source records | cycle_counts, cycle_count_lines |
| Inclusion | Lines of counts closed in the period |
| Exclusion | Lines not counted or still pending a recount |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (count closed date) |
| Business owner | Inventory manager |
| Required evidence | Blind cycle count observations |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Inventory |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/inventory/cycle-counts` |

### Finished stock turnover (`stock_turnover`)

| Field | Value |
| --- | --- |
| Definition | Times a year the current finished-profile stock would turn at the shipping rate of the last 90 days. |
| Formula | (shipped kg in the 90 days to the period end × 365 ÷ 90) ÷ available finished-profile kg now |
| Unit | count (higher is better) |
| Source records | dispatches, packing_list_items, profile_stock_batches |
| Inclusion | Shipments of the 90 days to the period end; available and reserved profile stock |
| Exclusion | Returned and damaged shipments; dispatched, scrap and rejected stock |
| Time basis | Trailing 90 days against current stock |
| Business owner | Inventory manager |
| Required evidence | Shipments and stock batches |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Inventory |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/inventory` |

### Aged finished stock (`stock_ageing`)

| Field | Value |
| --- | --- |
| Definition | Finished-profile stock older than 90 days as a share of finished-profile stock. |
| Formula | Σ kg of available or reserved batches created more than 90 days before the period end ÷ Σ kg of all such batches |
| Unit | % (lower is better) |
| Source records | profile_stock_batches |
| Inclusion | Available and reserved profile stock batches |
| Exclusion | Dispatched, scrap, rejected, transformed and in-transit batches |
| Time basis | Current balance at the time of reading; a past period does not reconstruct it |
| Business owner | Inventory manager |
| Required evidence | Batch creation date |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Inventory |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/inventory` |

### Items out of stock (`stockouts`)

| Field | Value |
| --- | --- |
| Definition | Active stores items whose recorded stock is at or below zero. |
| Formula | Count |
| Unit | count (lower is better) |
| Source records | inventory_items |
| Inclusion | Active stores items |
| Exclusion | Items without a stock observation (reported separately in the workspace) |
| Time basis | Current balance at the time of reading; a past period does not reconstruct it |
| Business owner | Inventory manager |
| Required evidence | Stores ledger balance |
| Missing data | Zero when none |
| Calculation version | P18.1 |
| Department | Inventory |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/inventory` |

### Items at reorder level (`low_stock`)

| Field | Value |
| --- | --- |
| Definition | Active stores items with a positive reorder level and stock at or below it. Units are counted, never added. |
| Formula | Count |
| Unit | count (lower is better) |
| Source records | inventory_items |
| Inclusion | Active items with a reorder level |
| Exclusion | Items without a reorder level |
| Time basis | Current balance at the time of reading; a past period does not reconstruct it |
| Business owner | Inventory manager |
| Required evidence | Stores ledger balance |
| Missing data | Incomplete when an item has no stock observation |
| Calculation version | WS1030.1 |
| Department | Inventory |
| Computed by | public.get_kpi_workspace |
| Drill-down | `/inventory/reorder` |

### Reserved stock (`reserved_kg`)

| Field | Value |
| --- | --- |
| Definition | Finished-profile kg held for orders by active reservations. |
| Formula | Σ reserved kg of active reservations |
| Unit | kg (no better direction) |
| Source records | profile_stock_reservations |
| Inclusion | Active reservations |
| Exclusion | Released, consumed and cancelled reservations |
| Time basis | Current balance at the time of reading; a past period does not reconstruct it |
| Business owner | Inventory manager |
| Required evidence | Reservation against an order |
| Missing data | Zero when none |
| Calculation version | P18.1 |
| Department | Inventory |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/inventory` |

### Unexplained count variance (`count_variance_kg`)

| Field | Value |
| --- | --- |
| Definition | Absolute kg difference between system and counted stock on cycle-count lines adjusted in the period. |
| Formula | Σ \|last counted kg − expected kg\| of adjusted lines |
| Unit | kg (lower is better) |
| Source records | cycle_count_lines, cycle_count_observations |
| Inclusion | Lines adjusted on counts closed in the period |
| Exclusion | Lines matched, moved or accepted without adjustment |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (count closed date) |
| Business owner | Inventory manager |
| Required evidence | Count observations and adjustment approval |
| Missing data | Zero when none |
| Calculation version | P18.1 |
| Department | Inventory |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/inventory/cycle-counts` |

### Working capital (`working_capital`)

| Field | Value |
| --- | --- |
| Definition | Receivables plus stock at cost less payables. |
| Formula | receivables + stock value − payables |
| Unit | INR (no better direction) |
| Source records | invoices, inventory_items, profile_stock_batches, foundry_billets |
| Inclusion | — |
| Exclusion | — |
| Time basis | Current balance at the time of reading; a past period does not reconstruct it |
| Business owner | Accounts head |
| Required evidence | Finished goods, billets and work in progress valued at cost |
| Missing data | Not measurable: finished profile, billet and work-in-progress stock are not valued at cost in the system |
| Calculation version | P18.1 |
| Department | Inventory (money: owner, admin, accounts) |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/payments` |

## Finance

### Receivables outstanding (`receivables_outstanding`)

| Field | Value |
| --- | --- |
| Definition | Positive balances due on open invoices now. |
| Formula | Σ max(balance due, 0) |
| Unit | INR (lower is better) |
| Source records | invoices |
| Inclusion | Generated, sent, partly paid and overdue invoices |
| Exclusion | Draft, paid, cancelled and deleted invoices; overpayments (customer credit, not a negative receivable) |
| Time basis | Current balance at the time of reading; a past period does not reconstruct it |
| Business owner | Accounts head |
| Required evidence | Invoice balances |
| Missing data | Zero when nothing is open |
| Calculation version | P18.1 |
| Department | Finance (money: owner, admin, accounts) |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/payments/collections` |

### Overdue receivables (`receivables_overdue`)

| Field | Value |
| --- | --- |
| Definition | Positive balances due on open invoices past their due date at the period end. |
| Formula | Σ max(balance due, 0) with due date before the period end |
| Unit | INR (lower is better) |
| Source records | invoices |
| Inclusion | Open invoices with a due date before the period end |
| Exclusion | Undated invoices |
| Time basis | Current balance at the time of reading; a past period does not reconstruct it; due dates judged at the period end |
| Business owner | Accounts head |
| Required evidence | Invoice due dates |
| Missing data | Zero when nothing is overdue |
| Calculation version | P18.1 |
| Department | Finance (money: owner, admin, accounts) |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/payments/collections` |

### Receivables ageing over 90 days (`receivables_over_90`)

| Field | Value |
| --- | --- |
| Definition | Share of open receivables more than 90 days past due; the 0–30, 31–60, 61–90 and 90+ buckets are shown beside it. |
| Formula | Σ balance more than 90 days past due ÷ Σ open balance |
| Unit | % (lower is better) |
| Source records | invoices |
| Inclusion | Open invoices with a positive balance |
| Exclusion | Undated invoices count as not yet due |
| Time basis | Current balance at the time of reading; a past period does not reconstruct it; age measured at the period end |
| Business owner | Accounts head |
| Required evidence | Invoice due dates and balances |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Finance (money: owner, admin, accounts) |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/payments/collections` |

### DSO (`dso_days`)

| Field | Value |
| --- | --- |
| Definition | Days of sales outstanding: receivables divided by average daily net invoicing over the 90 days to the period end. |
| Formula | receivables outstanding ÷ (net invoicing of 90 days ÷ 90) |
| Unit | days (lower is better) |
| Source records | invoices, credit_notes |
| Inclusion | Invoices and credit notes of the 90 days to the period end |
| Exclusion | Cancelled invoices |
| Time basis | Trailing 90 days to the period end |
| Business owner | Accounts head |
| Required evidence | Invoices and credit notes |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Finance (money: owner, admin, accounts) |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/insights/kpis` |

### Collection efficiency (`collection_efficiency`)

| Field | Value |
| --- | --- |
| Definition | Cash collected in the period out of what was collectable: collections plus what is still outstanding at the period end. |
| Formula | collections ÷ (collections + receivables outstanding) |
| Unit | % (higher is better) |
| Source records | payments, invoices |
| Inclusion | Receipts less refunds in the period; open balances at the period end |
| Exclusion | Credit-note adjustments; write-offs are not separated |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period |
| Business owner | Accounts head |
| Required evidence | Posted receipts and invoice balances |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Finance (money: owner, admin, accounts) |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/payments/collections` |

### Cash-in forecast accuracy (`cash_forecast_accuracy`)

| Field | Value |
| --- | --- |
| Definition | How close the receipts forecast captured before each week was to the receipts actually posted that week. |
| Formula | 1 − Σ \|actual − forecast\| ÷ Σ forecast, weeks starting in the period |
| Unit | % (higher is better) |
| Source records | cash_forecast_snapshots, payments |
| Inclusion | Weeks starting in the period with a snapshot captured before the week began |
| Exclusion | Weeks without such a snapshot; outflows (not measured) |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (week start) |
| Business owner | Accounts head |
| Required evidence | Weekly forecast snapshot |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Finance (money: owner, admin, accounts) |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/payments/cash-forecast` |

### Order profitability (`order_profitability`)

| Field | Value |
| --- | --- |
| Definition | Net profit (contribution less press conversion, die and overhead) as a share of revenue, over jobs completed in the period with actual cost evidence. |
| Formula | Σ net ÷ Σ revenue of evidenced jobs |
| Unit | % (higher is better) |
| Source records | job costing (private.p11_profit) |
| Inclusion | Completed jobs with actual costing evidence |
| Exclusion | Jobs with estimated or missing cost components |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (job completion date) |
| Business owner | Owner |
| Required evidence | Actual job costing for every job in scope |
| Missing data | Not reliable below 95 % of jobs evidenced; the evidenced share is shown (minimum coverage 95 %) |
| Calculation version | P18.1 |
| Department | Finance (money: owner, admin, accounts) |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/insights/costing/profit/by` |

### Contribution per kg (`contribution_per_kg`)

| Field | Value |
| --- | --- |
| Definition | Contribution per good kg over jobs completed in the period with actual cost evidence. |
| Formula | Σ contribution ÷ Σ good kg of evidenced jobs |
| Unit | INR/kg (higher is better) |
| Source records | job costing (private.p11_profit) |
| Inclusion | Completed jobs with actual costing evidence |
| Exclusion | Jobs with estimated or missing cost components |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (job completion date) |
| Business owner | Owner |
| Required evidence | Actual job costing |
| Missing data | Not reliable below 95 % of jobs evidenced (minimum coverage 95 %) |
| Calculation version | P18.1 |
| Department | Finance (money: owner, admin, accounts) |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/insights/costing/profit/by` |

### Metal exposure (`metal_exposure_kg`)

| Field | Value |
| --- | --- |
| Definition | Net priced metal position: fixed-price metal still to make less external bookings, priced billet stock and undelivered fixed-price billet purchases. |
| Formula | sold open kg − booked kg − priced stock kg − on order kg |
| Unit | kg (no better direction) |
| Source records | private.fs4_metal_exposure |
| Inclusion | Open fixed-price orders and priced supply |
| Exclusion | Unpriced metal, cast billets and scrap |
| Time basis | Current balance at the time of reading; a past period does not reconstruct it |
| Business owner | Owner |
| Required evidence | Price-linked order lines and metal bookings |
| Missing data | Lines without a quantity are counted and named |
| Calculation version | P18.1 |
| Department | Finance (money: owner, admin, accounts) |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/insights/metal-exposure` |

### Collections (`collections`)

| Field | Value |
| --- | --- |
| Definition | Customer receipts less refunds dated in the period. |
| Formula | Σ receipts − Σ refunds |
| Unit | INR (higher is better) |
| Source records | payments |
| Inclusion | Paid receipts and refunds dated in the period |
| Exclusion | Reversed receipts and credit-note adjustments |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (payment date) |
| Business owner | Accounts head |
| Required evidence | Bank-reconciled receipts |
| Missing data | Zero when nothing was received |
| Calculation version | FS77.1 |
| Department | Finance (money: owner, admin, accounts) |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/payments/receipts` |

### Net invoicing (`invoiced_value`)

| Field | Value |
| --- | --- |
| Definition | Invoices dated in the period less credit notes issued in the period. |
| Formula | Σ invoice grand total − Σ credit note total |
| Unit | INR (higher is better) |
| Source records | invoices, credit_notes |
| Inclusion | Generated, sent, partly paid, paid, overdue and credited invoices |
| Exclusion | Draft and cancelled invoices; reversed credit notes |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period |
| Business owner | Accounts head |
| Required evidence | Tax invoices and credit notes |
| Missing data | Zero when nothing was invoiced |
| Calculation version | FS77.1 |
| Department | Finance (money: owner, admin, accounts) |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/invoices` |

### Gross invoiced (`invoiced_gross`)

| Field | Value |
| --- | --- |
| Definition | Issued invoice grand totals dated in the period, including credited invoices. |
| Formula | Σ invoice grand total |
| Unit | INR (higher is better) |
| Source records | invoices |
| Inclusion | Issued invoices dated in the period |
| Exclusion | Draft and cancelled invoices |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period |
| Business owner | Accounts head |
| Required evidence | Tax invoices |
| Missing data | Incomplete when an invoice has no total |
| Calculation version | WS1030.1 |
| Department | Finance (money: owner, admin, accounts) |
| Computed by | public.get_kpi_workspace |
| Drill-down | `/invoices/database` |

### Overdue invoices (`overdue_invoices`)

| Field | Value |
| --- | --- |
| Definition | Open invoices with a positive balance past their due date. |
| Formula | Count |
| Unit | count (lower is better) |
| Source records | invoices |
| Inclusion | Open invoices due before today |
| Exclusion | Undated invoices |
| Time basis | Current balance at the time of reading; a past period does not reconstruct it |
| Business owner | Accounts head |
| Required evidence | Invoice due dates |
| Missing data | Zero when none |
| Calculation version | WS1030.1 |
| Department | Finance (money: owner, admin, accounts) |
| Computed by | public.get_kpi_workspace |
| Drill-down | `/invoices` |

### Conversion cost per tonne (`conversion_cost_per_tonne`)

| Field | Value |
| --- | --- |
| Definition | Press conversion, energy and die amortisation of jobs completed in the period per good tonne, from actual job costing. |
| Formula | Σ (conversion + energy + die cost) ÷ good tonnes |
| Unit | INR/t (lower is better) |
| Source records | job costing (private.fs12_job_costs) |
| Inclusion | Jobs completed in the period |
| Exclusion | Metal, finishing, packing, freight and the recoverable-scrap credit |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (job completion date) |
| Business owner | Accounts head |
| Required evidence | Actual job costing for every job in scope |
| Missing data | Not captured while any job lacks one of the three components |
| Calculation version | FS12.1 |
| Department | Finance (money: owner, admin, accounts) |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/insights/costing` |

## Logistics

### OTIF (`otif`)

| Field | Value |
| --- | --- |
| Definition | Order lines dispatched in full (less the owner's tolerance) on or before their first promised date. |
| Formula | Lines on time and in full ÷ lines whose first promise fell due |
| Unit | % (higher is better) |
| Source records | order line schedules, dispatches, packing_list_items |
| Inclusion | Order lines whose first promise fell due in the period |
| Exclusion | Lines with no quantity; cancelled orders |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (first promised date) |
| Business owner | Dispatch manager |
| Required evidence | Promise dates and packed quantities |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | FS77.1 |
| Department | Logistics |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/insights/otif` |

### Shipped aluminium (`shipped_kg`)

| Field | Value |
| --- | --- |
| Definition | Net packing-list kg of shipments physically dispatched in the period. |
| Formula | Σ net packed kg |
| Unit | kg (higher is better) |
| Source records | dispatches, packing_list_items |
| Inclusion | Activated shipments with a movement time and positive packed kg |
| Exclusion | Pending, returned and damaged shipments; deleted orders |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (movement date) |
| Business owner | Dispatch manager |
| Required evidence | Packing list and gate movement |
| Missing data | Zero when nothing moved |
| Calculation version | P18.1 |
| Department | Logistics |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/dispatches/database` |

### On-time dispatch (`on_time_dispatch`)

| Field | Value |
| --- | --- |
| Definition | Shipments dispatched on or before the order's expected dispatch date. |
| Formula | On-time shipments ÷ shipments with an expected date |
| Unit | % (higher is better) |
| Source records | dispatches, orders, packing_list_items |
| Inclusion | Shipments counted in shipped kg with an expected date |
| Exclusion | Shipments without an expected date; returned and damaged shipments |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (movement date) |
| Business owner | Dispatch manager |
| Required evidence | Expected date and gate movement |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Logistics |
| Computed by | private.kpi_values (fs_kpi, analytics, control tower, MIS pack, KPI workspace) |
| Drill-down | `/dispatches` |

### Loading accuracy (`loading_accuracy`)

| Field | Value |
| --- | --- |
| Definition | Closed vehicle loads whose every item was confirmed with no loading exception. |
| Formula | Closed loads with all items confirmed and none an exception ÷ closed loads with confirmations |
| Unit | % (higher is better) |
| Source records | factory_vehicle_loads, factory_vehicle_load_items, load_item_confirmations |
| Inclusion | Loads dated in the period and closed |
| Exclusion | Cancelled loads; loads with no confirmation |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (load date) |
| Business owner | Dispatch manager |
| Required evidence | Scan or manual confirmation per item |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Logistics |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/dispatches/loading` |

### Freight per kg (`freight_per_kg`)

| Field | Value |
| --- | --- |
| Definition | Freight billed (else chosen) per kg moved, over freight decisions made in the period. |
| Formula | Σ billed (else chosen) amount ÷ Σ weight kg |
| Unit | INR/kg (lower is better) |
| Source records | freight_decisions |
| Inclusion | Current freight decisions made in the period with a weight |
| Exclusion | Superseded decisions |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (decision date) |
| Business owner | Dispatch manager |
| Required evidence | Transporter bill against the decision |
| Missing data | Not reliable below 95 % of decisions billed; the billed share is shown (minimum coverage 95 %) |
| Calculation version | P18.1 |
| Department | Logistics (money: owner, admin, accounts) |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/dispatches/freight` |

### Dispatch turnaround (`dispatch_turnaround`)

| Field | Value |
| --- | --- |
| Definition | Median hours from starting to load a vehicle to the shipment leaving the gate. |
| Formula | Median of (dispatch movement − loading start) hours |
| Unit | hours (lower is better) |
| Source records | loading_sessions, dispatches |
| Inclusion | Completed loading sessions whose dispatch moved in the period |
| Exclusion | Cancelled sessions; dispatches without a loading session |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (movement date) |
| Business owner | Dispatch manager |
| Required evidence | Loading start and gate movement times |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Logistics |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/dispatches` |

### Delivery discrepancies (`delivery_discrepancies`)

| Field | Value |
| --- | --- |
| Definition | Deliveries the customer received short, damaged or not accepted in full. |
| Formula | Receipts with shortage or damage kg, or not accepted in full ÷ receipts |
| Unit | % (lower is better) |
| Source records | delivery_receipts |
| Inclusion | Current delivery receipts recorded in the period |
| Exclusion | Superseded receipts |
| Time basis | Indian business dates (Asia/Kolkata) inside the selected period (receipt recorded) |
| Business owner | Dispatch manager |
| Required evidence | Signed delivery receipt or POD |
| Missing data | Shown as not captured, never as zero, when the period has no qualifying record |
| Calculation version | P18.1 |
| Department | Logistics |
| Computed by | private.p18_kpi_values (public.kpi_command) |
| Drill-down | `/dispatches` |

### Dispatched, awaiting invoice (`unbilled_dispatches`)

| Field | Value |
| --- | --- |
| Definition | Verified dispatches without a live issued invoice. |
| Formula | Count |
| Unit | count (lower is better) |
| Source records | dispatches, invoices |
| Inclusion | Moved shipments with packed kg |
| Exclusion | Returned and damaged shipments |
| Time basis | Current balance at the time of reading; a past period does not reconstruct it |
| Business owner | Accounts head |
| Required evidence | Dispatch and invoice link |
| Missing data | Zero when none |
| Calculation version | WS1030.1 |
| Department | Logistics |
| Computed by | public.get_kpi_workspace |
| Drill-down | `/invoices/eligibility` |

### Unresolved shipment evidence (`shipment_evidence_gaps`)

| Field | Value |
| --- | --- |
| Definition | Activated dispatches missing the movement time or a positive packing quantity. |
| Formula | Count |
| Unit | count (lower is better) |
| Source records | dispatches, packing_list_items |
| Inclusion | Activated dispatches |
| Exclusion | — |
| Time basis | Current balance at the time of reading; a past period does not reconstruct it |
| Business owner | Dispatch manager |
| Required evidence | Dispatch record |
| Missing data | Zero when none |
| Calculation version | WS1030.1 |
| Department | Logistics |
| Computed by | public.get_kpi_workspace |
| Drill-down | `/dispatches` |
