# 14 — Business policy decisions and assumptions

Each item needs a named owner's decision. Until decided, the conservative default applies.

| ID | Decision needed | Owner | Conservative default in force |
| --- | --- | --- | --- |
| D-01 | Merge the 225 uncommitted fenestration/configurator changes in the main checkout with this branch, and in which order | Owner of that work | Kept separate. This branch does not include or modify them. |
| D-02 | Apply the branch ruleset in `.github/rulesets/main-release-protection.json` to `main` | Repository owner | Not applied. The ruleset requires a PR, linear history and the `Release gate` + `database-contracts` checks. It asks for **0** approving reviews because there is one maintainer; raise it to 1 when a second reviewer exists. |
| D-03 | Repository visibility. It is public and holds audit outputs, evidence bundles and development logs. | Repository owner | Unchanged. Recommendation: make it private before real factory data or a staging URL is referenced from it. See `06_SECURITY_AND_ACCESS_MATRIX.md`. |
| D-04 | Apply `20261213100000_aud001_chemistry_audit_evidence.sql` to hosted Supabase | Release owner | Not applied. It is additive (one function, two triggers) and changes no data. Historical chemistry rows recorded since `20261201200700` have no audit rows and are **not** back-filled; back-filling would invent audit history. |
| D-05 | Approval-authority bands, discount and price-override limits, quality-concession authority | Owner / finance / quality heads | Not changed in this pass. |
| D-06 | Compare the hosted database with an LF replay, read-only, to learn whether any migration was applied from a CRLF (Windows) copy and silently skipped a text patch (confirmed for `20261125140000` on a CRLF checkout) | Release owner | Not done; no hosted query was run. Any repair would be a new migration reviewed separately. |
| D-07 | Apply Phase 2 migrations `20261213200000` (inventory balance must match the ledger at commit), `20261213300000` (unified audit trail view) and `20261213400000` (dispatch of finished shared lots) to hosted | Release owner | Not applied. Before `20261213200000`, run the stock reconciliation on hosted: an item whose balance already differs from its ledger is refused at its next movement either way, but should be reconciled first. |
| D-08 | Whether a shared production job's finished lots may be dispatched line by line (restored by `20261213400000`) or only when every lot of the job is released | Owner / dispatch head | Line by line, each bundle capped at its own lot's released weight, as designed in `20261125140000`. Mill-finish shared jobs still need the whole job released. |
