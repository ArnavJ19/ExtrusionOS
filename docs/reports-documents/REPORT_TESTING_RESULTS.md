# Report testing results

Run on 23 December 2026 on a Windows development PC, with synthetic data only. Databases were temporary PGlite copies built by replaying every migration in the repository.

| Check | Result |
|---|---|
| Every migration replayed in order, including the three new ones | Pass |
| `tests/reports-documents-sql.test.mjs` | 22 of 22 |
| `tests/reports-documents-unit.test.mjs` | 12 of 12 |
| `tests/reports-documents-browser.test.mjs` (Chromium, desktop and phone) | 5 of 5 |
| All existing unit tests | 2,070 passed, 0 failed, 12 marked "to do" before this work |
| All database tests | 2,351 of 2,351 |
| Type check | Pass |
| Lint, whole repository | 0 errors |
| Production build | Pass |
| Migration checksums | The three new files are recorded. The check itself reports 8 older migrations with Windows line endings, which this work did not touch |

## What the tests cover

- **Database:** numbering, constraints, access for each role, another company's data, immutability, append-only history.
- **Generation:** all 474 documents drawn blank and filled, with signatures never alone on a page; every document type reads its sources for a period and for a real record; PDF, Excel, CSV and ZIP are real files.
- **Workflow:** each of the 38 triggers fires once from its own event, and each of the 12 gates blocks its step until its documents are finished. Also three different people, returns, amendments, overrides, printing, schedules, contingency numbers, readings outside limits and failed checks.
- **Security:** finance and HR stay private, amounts are removed by role, dealers and signed-out visitors are refused, QR codes need a sign-in, spreadsheet formulas are neutralised.
- **Figures:** each job is counted once however it is grouped, and cost totals match the ERP's own job costing.

## Not tested

- **The full browser suite** for the rest of the ERP. Only the browser tests for this feature were run.
- **A real Supabase server.** PGlite does not enforce every hosted permission rule. Rehearse on a copy first.
- **The ten manufacturing flows as one person clicking from start to end.** Each trigger, gate and document step is tested, but separately.
- **Real printers, label printers and scanned paper.**
- **Real data volumes.**
- **Use on the shop floor.** Nobody has filled in a form at a press.

## Run them again

```powershell
npm run test:unit
```

```powershell
npm run test:database
```

```powershell
node --no-warnings --experimental-strip-types --test tests/reports-documents-browser.test.mjs
```

The browser test starts its own temporary server on port 4197.
