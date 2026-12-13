# 14 — Business policy decisions and assumptions

Each item needs a named owner's decision. Until decided, the conservative default applies.

| ID | Decision needed | Owner | Conservative default in force |
| --- | --- | --- | --- |
| D-01 | Merge the 225 uncommitted fenestration/configurator changes in the main checkout with this branch, and in which order | Owner of that work | Kept separate. This branch does not include or modify them. |
| D-02 | Apply the branch ruleset in `.github/rulesets/main-release-protection.json` to `main` | Repository owner | Not applied. The ruleset requires a PR, linear history and the `Release gate` + `database-contracts` checks. It asks for **0** approving reviews because there is one maintainer; raise it to 1 when a second reviewer exists. |
| D-03 | Repository visibility. It is public and holds audit outputs, evidence bundles and development logs. | Repository owner | Unchanged. Recommendation: make it private before real factory data or a staging URL is referenced from it. See `06_SECURITY_AND_ACCESS_MATRIX.md`. |
| D-04 | Apply `20261213100000_aud001_chemistry_audit_evidence.sql` to hosted Supabase | Release owner | Not applied. It is additive (one function, two triggers) and changes no data. Historical chemistry rows recorded since `20261201200700` have no audit rows and are **not** back-filled; back-filling would invent audit history. |
| D-05 | Approval-authority bands, discount and price-override limits, quality-concession authority | Owner / finance / quality heads | Not changed in this pass. |
