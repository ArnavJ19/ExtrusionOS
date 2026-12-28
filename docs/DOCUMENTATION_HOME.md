# Documentation home (FS-107)

Written 18 November 2026. **Living documents** — these describe the system as it is now and are kept current:

- Root: `CLAUDE.md`, `AGENTS.md`, `README.md`, `MODULES.md`; the catalogues `FABLE_SUGEGSTIONS.md`, `NOV_UPGRADES.md`, `AUTOPILOT_UPGRADES.md`, `UPGRADE_EOS.md`.
- `docs/`: `00_README_INDEX.md`, `ARCHITECTURE.md`, `PROJECT_CONTEXT.md`, `DATABASE_AND_RLS.md`, `SECURITY_CHECKLIST.md`, `BUSINESS_LOGIC_AND_CALCULATIONS.md`, `KPI_DICTIONARY.md`, `DEPLOYMENT_AND_ENVIRONMENT.md`, `UI_UX_GUIDELINES.md`, `CODING_STANDARDS.md`, `IMPLEMENTATION_RULES.md`, `REPORTS_AND_PDFS.md`, `SUPABASE_STORAGE_AND_FILES.md`, `STAGING_E2E.md`, `QA_AUDIT_CHECKLIST.md`, `ROADMAP_AND_SCOPE_CONTROL.md`, `TROUBLESHOOTING_AND_AUDIT_PROMPTS.md`, `MODULES.md`.
- Decisions: `docs/decisions/` (0001 single company, 0002 command functions, 0003 one stock ledger, 0004 business date, 0005 one KPI path).
- FABLE delivery: each recommendation has a workstream, current status and evidence. [Workstream map](implementation/FABLE_DEPENDENCY_MAP.md), [Progress tracker](implementation/FS_PROGRESS.json)
- Factory pilot: readiness, staff practice, and the printed recovery procedure. [Release and factory pilot](implementation/FS_RELEASE_FACTORY_PILOT_REPORT.md), [Factory recovery runbook](implementation/FS_FACTORY_RECOVERY_RUNBOOK.md)

**Generated folders.** `playwright-report/` and `test-results/` are already ignored by git and are not tracked.

## Archived records

The dated reports and one-off scripts were moved on 28 December 2026 with the owner's approval. Nothing was deleted, and `git log --follow` shows each file's history.

| Folder | Holds |
| --- | --- |
| `docs/archive/2026/root/` | 38 dated reports that stood in the main folder |
| `docs/archive/2026/reports/` | 40 dated reports that stood in `docs/` |
| `scripts/archive/` | 52 one-off audits, rehearsals, previews and evidence captures |

An archived report describes the day it was written, not the system as it is now. Links to and from these files were updated; plain mentions in other old records still show the earlier path.

Two scripts stay in `scripts/` because tests use them: `audit-production-report-reconciliation.mjs` and `audit-production-scrap-repeat.mjs`. New dated reports go to `docs/archive/<year>/` once they are finished.
