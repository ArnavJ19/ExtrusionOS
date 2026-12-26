# Deployment and migration guide

Nothing has been applied to the live database.

## Before

1. Take a backup or confirm point-in-time recovery.
2. Check that these are the newest migrations and that every earlier one is on the live database.
3. Rehearse on a copy with real data volumes.

## Apply, in order

1. `20261222100000_reports_documents_centre.sql`
2. `20261222110000_reports_documents_gateway.sql`
3. `20261222120000_reports_documents_catalogue.sql` (about 900 KB)

Each runs in one transaction. The first adds triggers to busy tables and needs a short lock, so use a quiet hour. A lock timeout rolls it back safely; run it again.

Apply the database first, then deploy the application.

## Check afterwards

```sql
select count(*) from doc_types;                                           -- 474
select count(*) from doc_template_versions where state = 'approved';      -- 0
select count(*) from doc_gate_requirements where enabled;                 -- 0
```

Then open `/documents` as the owner, a press operator and accounts. Accounts sees Finance and Costing; the operator does not.

## Turn it on slowly

1. Approve one department's templates after checking the paper with the people who use it.
2. Run it beside the existing paper for a week.
3. Turn on that department's gate.
4. Move to the next department.

## If something goes wrong

- A step is blocked: turn its gate off in Configuration, or use the two-person override.
- Automatic documents are wrong: disable the rule in Configuration.
- The screens fail: redeploy the previous application. The new tables do no harm unused.

## Keeping it current

```powershell
node --no-warnings --experimental-strip-types scripts/build-document-docs.mjs --write
```

A test fails when these registers no longer match the code. Never edit an applied migration; add a new one.
