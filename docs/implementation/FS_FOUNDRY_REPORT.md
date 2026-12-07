# Foundry, scrap, and instruments

| Item | Application workflow |
| --- | --- |
| FS-09 | **Foundry > Metal reconciliation** shows daily and monthly statements, measured cast, extrusion, finishing and dispatch balances, and separate evidence and tolerance states. Signed boundary counts cover raw metal, billets, WIP, vendor custody, finished metal, scrap and dross. Approved tolerances control posting. Cast variances retain a task and independent loss review. |
| FS-14 | Save a planned heat, select weighed source lots, review the weighted chemistry, and post the charge to start melting. Cast good billets, rejects and dross are weighed separately. The heat carries treatment observations and a homogenising run against an approved recipe and furnace. Billet release reads the current cast assay and furnace decision. |
| FS-29 | Weigh and label a scrap bin, follow its remelt postings to their heat, and compare opening, generated, received, remelted, sold and closing kg in **Scrap and remelt**. Dross has a separate bin and processor dispatch. Scrap sales can draw from a specific grade-compatible bin, retain a benchmark-based buyer offer, and carry an accounts-entered TCS decision through invoice totals and PDF. |
| FS-47 | **Foundry > Instrument readings** registers calibrated instruments, rotates credentials and shows verified packets. A device can post weighbridge readings, platform weights, spectrometer samples, oven temperatures, press telemetry and meter values. Gross and tare enter the existing weighing-session workflow. Platform and spectrometer evidence link to the heat or bin. Oven readings enter the treatment record. The screens label manual readings and operator-imported files. |
| FS-112 | An authorised reviewer independently approves the company's source-backed alloy revision. Every new heat assay evaluates the same server-side limits, rejects impossible totals, shows each element's result and blocks failed release. Borderline results require an independent named decision with a reason. |
| FS-120 | The scrap movement register keeps a lot's observed opening and every posted receipt, generation, charge, return, sale and processor withdrawal. Yard observations link by lot ID. Casting rejects, dross and measured saw scrap become lot records. Older yard allocations without a physical lot appear explicitly in the reconciliation. |

On 6 December direct yard-weighing reads were restricted to linked lots and authorized foundry roles in the same company. The database regression verified inventory, a second company, sales and a dealer, refused a direct edit and confirmed that the monthly reconciliation command includes older weighings.

## Acceptance evidence

[See the signed-in screenshots](../evidence/FS_FOUNDRY/README.md). The browser walkthrough uses the real Next.js routes, a disposable Supabase Auth and PostgreSQL stack, and synthetic role sessions.

The focused run passed all 61 tests. The [Foundry workstream tests](../../tests/fs-foundry-workstream.test.mjs) cover an incomplete lot assay, stale and repeated charge requests, scrap balances, tenant and role isolation, cast mass conservation, impossible chemistry, independent borderline review, the homogenising gate, and the scrap sale invoice amounts. [The concurrency check](../../scripts/verify-fs-foundry-concurrency.mjs) used two authenticated PostgreSQL sessions to compete for 20 kg. One posted 15 kg, one rolled back, and 5 kg remained.

The 12-screen browser walkthrough rejected an incompatible alloy, an oversized cast, and release of failed chemistry. It then posted an approved device retest, released the oven run, marked the heat ready and reconciled the scrap and plant records. The three charge lots weighed 80 kg. The measured cast split into 43.6 kg of good billets, 21 kg of rejects, 4.4 kg of dross and 11 kg of loss.

The 355 database files replayed in PGlite and native PostgreSQL. The native contract checks passed and the generated schema and trigger inventory were refreshed. Lint, TypeScript and the Webpack production build passed. The broader test runner reported browser failures from a missing Chromium executable in its sandbox path. The database advisor flagged existing authorised views outside this workstream.

Reproduce the walkthrough by replaying the baseline and migrations into a fresh local Supabase stack. Load [the synthetic fixture](../../scripts/lib/fs-foundry-demo.sql), start Next.js against the local stack, and run [the Chromium walkthrough](../../scripts/capture-fs-foundry.mjs) with the local `EOS_FOUNDRY_ANON_KEY`. Set `EOS_FOUNDRY_BASE` and `EOS_FOUNDRY_SUPABASE` if using ports other than the script defaults. Fixture alloy limits, kilogram tolerances, and commercial amounts illustrate the workflow only.

## Factory acceptance

Enter Omalco's approved alloy limits, tolerances, recipes, opening counts and commercial references. Have the assigned production and quality users walk one physical heat from the yard bin through billet release. Check the counted metal and periodic reconciliation against the weighbridge and signed warehouse records.

Register each surveyed device and give its local adapter the credential once. The [on-site agent](../../scripts/foundry-edge-agent.mjs) requires Node 22 and a line-oriented JSON adapter. It reads standard input or the configured TCP socket, preserves packet IDs across retries, and sends to the HTTPS application endpoint. Set `EOS_INSTRUMENT_URL`, `EOS_INSTRUMENT_ID`, and `EOS_INSTRUMENT_TOKEN`. For a TCP adapter, also set `EOS_INSTRUMENT_TCP_HOST` and `EOS_INSTRUMENT_TCP_PORT`.

| Device | Subject | Readings |
| --- | --- | --- |
| Weighbridge | `weighing_session` | `reading` gross or tare, `value`, `unit` kg or t, `stable`, `vehicle`, optional `slip` |
| Platform scale | `heat` or `scrap_bin` | `weight_kg`, `stable` |
| Spectrometer | `heat` | `composition` as percent by element |
| Oven controller | `homogenising` or `treatment` | `temperature_c` |
| Press PLC | `production_job` | `billet_count`, `cycle_seconds`, `pressure_bar`, `ram_mm_s` |
| Energy meter | `machine` | `kwh` |

Each adapter sends `packet_id`, `measured_at` with a timezone, `subject_kind`, `subject_id`, and the `readings` object. Match the device code to the weighing session's instrument reference. Device commissioning, historical lot opening counts, and hosted release require factory and release acceptance.
