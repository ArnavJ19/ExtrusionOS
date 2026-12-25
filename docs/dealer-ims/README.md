# Dealer inventory system

Every Omalco dealer gets a complete inventory and billing system, modelled on the earlier Om Udyog Inventory Management System. Om Udyog is the first dealer. Omalco's owner and admins add, open, close and delete dealers under **Dealers**; a dealer's own people sign in and see only their dealer.

| Document | Holds |
|---|---|
| [PARITY_MATRIX.md](PARITY_MATRIX.md) | Every feature of the earlier Om Udyog system, where it is now, its status and its test |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Design decisions, how dealers are kept apart, data model, the API |
| [CONTROLS.md](CONTROLS.md) | Permission matrix, separation of duties, procedures, alerts |
| [MIGRATION.md](MIGRATION.md) | Moving an earlier system's data into one dealer, rehearsal, cutover and rollback |
| [OPERATIONS.md](OPERATIONS.md) | Adding and removing dealers, deployment, environment variables, rollback, schedule |
| [VERIFICATION.md](VERIFICATION.md) | Test results, security review, limitations, decisions, acceptance checklist |

**Status on 25 December 2026:** built, reviewed and tested with synthetic data. The database files `20261224300000` to `20261224680000` are on the hosted project, checked there with a trial dealer and a trial conversation that were rolled back. `20261224690000`, which hides the money in stored papers from people who may not see it, is still to be applied. The code is on the branch `release/om-udyog`, merged with `main`. The app itself is not deployed and not yet accepted by the business. The latest results are in [VERIFICATION.md](VERIFICATION.md), those of the reporting part in its [completion report](../om-udyog-bi/COMPLETION_REPORT.md).
