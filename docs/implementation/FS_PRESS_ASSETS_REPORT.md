# Press and asset performance

1 December 2026

| Item | Connected workflow |
| --- | --- |
| FS-15 | The press workstation shows the job, die, billet length, target, weighed good output and live billet count. Operators can tap a billet, record die change or a named stoppage, and finish through the existing reviewed output workflow. The billet log keeps the linked billet, measurements and accountable operator. The floor report uses observed running time, configured shifts, an approved profile/press rate and measured output. Shift handover stores these measures with two supervisor signatures. |
| FS-16 | Die life retains rated and comparable retired-die life, eight-week usage, open demand, supplier lead time, maker comparisons, customer ownership, invoice amortisation and rack QR. The correction loop keeps the defect, photos, correction action, trial and release decision. |
| FS-30 | Preventive maintenance supports calendar days, observed running hours and billet pushes. A booked checklist requires all items before the record can close. The spares register keeps criticality and minimum stock. Machine performance shows elapsed repair times, recorded running hours between failures and approved maintenance cost per measured tonne. |
| FS-31 | The energy view joins closed electricity and gas readings with measured press output and completed homogenising and ageing loads. Melting and compressor periods can use weighed throughput with a reference. Whole-day periods and unambiguous shifts at the same site are supported. The foundry reports the charge-share of weighed scrap and purchased chips by heat. |
| FS-124 | Starting a breakdown links and holds every running job on the press in the same transaction. The workstation refreshes the job queue immediately, and the breakdown contributes to the floor timeline and scheduler. The machine record links its breakdowns, interrupted jobs, recent production, meter readings and critical spares. Maintenance signs return to service before staff resume the held job. |
| FS-125 | Keyed die metrics update when a billet is pushed, voided or measured, and from the existing die-usage, quality, correction and nitriding records. The die record shows physical billet counts since new and nitriding and separate weighed press output. |

Stretching and cutting record input, output and losses in sequence. The configured ageing recipe controls the oven load. Quality records a Webster hardness result against the profile minimum before treatment acceptance. The stock release guard checks the total released weight against accepted ageing weight.

## Verification

- All 364 baseline and migration files replayed in a clean local Supabase PostgreSQL database. The public TypeScript contracts and trigger catalog were regenerated and checked.
- Nine native scenarios passed. They covered overnight shifts, overlapping losses, measured output and OEE, company and role isolation, retrying a push, plan and work order, die counters after void, job hold and return to service, an independent-session job lock, meter factors and inherited shifts, stage weights and hardness, and signed handover. A separate rollback check released 210 kg and rejected a second 200 kg bundle against 405 kg of accepted ageing output.
- The focused workstation, handover, planning and die suites passed 74 tests, including the existing finish-job confirmation, correction loop, QR and scheduler replan.
- The final workstation rerun passed 19 browser regressions. Lint, TypeScript and the production Webpack build passed on the verified source.
- The earlier repository-wide run reported 3,853 passes and 28 failures. Targeted reruns passed the three workstation regressions found in that run. The other failures also reproduce at the starting commit, including the Batch 9 browser bundle error, older delay notice and quote shortcut expectations, and the stale scrap-yard and weighbridge assertions.

The [screenshot index](../evidence/FS_PRESS_ASSETS/README.md) shows the connected workflow on a phone and desktop using synthetic records. The operator used the mobile checklist, confirmed an item by keyboard, entered billet measurements, then reported the fault that held the linked job.

## Operating Setup

- Use the existing press planning setup to approve profile/press rates and mark scheduled maintenance. The report shows an unclassified interval or a missing weight when the evidence is incomplete. The OEE calculation keeps measured performance above 100% visible for rate review.
- Allocate a meter to one asset and energy type for a non-overlapping period. The press electricity benchmark uses CEA's published FY 2023-24 value of 0.727 kg CO2/kWh. Natural gas uses the supplier's net calorific value and the IPCC stationary combustion CO2 factor. These are operating estimates. [CEA Annual Report 2024-25](https://www.cea.nic.in/api/dashboardReports/view-pdf/en/62d073ce-f773-469e-acc7-366113cbbd5f), [IPCC 2006 Guidelines, volume 2, chapter 2](https://www.ipcc-nggip.iges.or.jp/public/2006gl/pdf/2_Volume2/V2_2_Ch2_Stationary_Combustion.pdf)
- Enter Omalco's real shift, meter, profile minimum, maintenance and die settings during factory acceptance. Physical readings, device connectivity and hosted rollout require their own checks. Billet measurements accept manual readings, including values the operator obtains from a PLC display.

The implementation uses additive migrations `20261201220000` and `20261201220100`. The new records enable RLS and restrict direct client access. The application commands derive the company and operator from the authenticated session and reuse the existing job and maintenance procedures. The linked source was based on `5537dcd`, the shared local branch tip.

To reproduce the local checks, replay the migrations into a disposable Supabase database, load `scripts/lib/fs-press-acceptance.sql`, then run `node scripts/verify-fs-press-assets.mjs` with `EOS_CONTRACT_DATABASE_URL` set to that database. Set `EOS_PRESS_KEEP_FIXTURES=1` on the first run to retain the energy, treatment and signed handover data for `scripts/capture-fs-press-assets.mjs`. The browser capture uses the local app and the historical shift day as `EOS_PRESS_DAY`.
