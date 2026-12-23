# Database schema changes

Three additive migrations. No existing table or column is dropped, renamed or retyped.

| Migration | Contents |
|---|---|
| `20261222100000_reports_documents_centre.sql` | 21 `doc_` tables, row-level security, guards, content functions, triggers, gates, reconciliation |
| `20261222110000_reports_documents_gateway.sql` | `document_read`, `document_command`, the private `document-scans` bucket, the hourly job |
| `20261222120000_reports_documents_catalogue.sql` | Generated: approved sources, 474 document types, first template drafts |

## Tables

| Table | Holds |
|---|---|
| `doc_types`, `doc_template_versions` | The register and every template revision. One approved revision at a time |
| `doc_number_counters` | Numbers, taken under a row lock so two people never get the same one |
| `doc_instances`, `doc_snapshots` | Each document, and the values it was submitted with |
| `doc_entries`, `doc_entry_changes` | Values typed by people, and each change with its reason |
| `doc_status_history`, `doc_approvals`, `doc_access_log` | Append-only history |
| `doc_attachments` | Scans of signed paper |
| `doc_trigger_rules`, `doc_generation_jobs` | Automatic creation and its failures |
| `doc_gate_requirements`, `doc_gate_overrides` | What each step needs, and two-person exceptions |
| `doc_print_destinations`, `doc_print_jobs` | Printers and the queue |
| `doc_schedules`, `doc_favourites`, `doc_tolerances`, `doc_standards` | Schedules, favourites, approved limits |

## Changes to existing objects

- Two triggers, `zz_doc_source_event` and `zz_doc_gate`, on the operational tables listed in [WORKFLOW_TRIGGER_MATRIX.md](WORKFLOW_TRIGGER_MATRIX.md). They return at once when no template is approved and no gate is on, which is the state after installing.
- One trigger on `companies` that adds the register to a new company.
- `private.ap_job_registry` and `private.ap_job_execute` are extended with `documents.worker`. The earlier versions are kept and called.

## Undoing it

Turn the gates off and disable the triggers first. The tables can then stay unused. Do not drop them once real documents exist, because they are quality records.
