# Pilot opening-data template

[The synthetic example](./synthetic-opening-data.json) shows one pilot line and one order family across all 20 record groups. It contains fabricated training identifiers and placeholder references. Use the same schema for a separately prepared opening set and set `datasetKind` to `prepared`. Keep sensitive business data in the approved restricted location for reconciliation.

Use consistent company and site references. Entity IDs are unique within their group and referenced by other records. Keep document numbers and the physical `custodyRef` stable across rechecks. Stock and WIP may share an origin lot, but each physical holding needs a distinct custody reference. Use the authoritative measured weight and retain the supporting count, ownership and location evidence. A purchase line can reference a profile, an alloy or an item from the separately controlled item master.

Use decimal strings for weights, quantities, rates and amounts. Order lines carry original and remaining quantities, and the document total is based on the original line quantities. This preflight expects taxable value and tax to be rounded to paise per line, and sums those amounts. Reconcile any historical document with a different approved rounding basis before using the opening set. Advance and subledger balances are original value less amount already posted or applied. Enter independent control totals from the cutover reconciliation.

Use dates in `YYYY-MM-DD` and timestamps with an explicit offset. The snapshot has one cutover instant and uses Asia/Kolkata for document business dates. Evidence references must point to actual controlled documents in any prepared dataset. Instrument calibration and approval references still require departmental review.

```powershell
node scripts/validate-core-pilot-data.mjs docs/core-pilot/templates/synthetic-opening-data.json
node --test tests/core-pilot-data.test.mjs
```

The validator reads a local file, prints counts or actionable field errors, and makes no database calls. Passing the preflight confirms structure and the checks listed here. The factory must still approve actual opening figures, SOPs, permissions and reconciliation.
