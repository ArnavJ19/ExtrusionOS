# Reports & Documents Centre: architecture

One catalogue describes every document. The database, the screens, the PDFs and the registers are all built from it.

```
lib/documents/catalogue/*.ts   474 documents in a short text format
lib/documents/sources.ts       approved SQL for records, lists and report data sets
        |  scripts/build-document-catalogue.mjs (checks each source against the real schema)
        v
migration 20261222120000       private.doc_*_catalog() and first template drafts
        |
public.document_read / public.document_command     the only way in; both check company and role
        |
app/(dashboard)/documents/(centre)     screens
app/api/pdf/documents                  PDF, Excel, CSV and ZIP
```

## Decisions

- **One generic engine, not 474 forms.** A document is a list of blocks: fields, tables, checks and notes. A new document is a new catalogue entry or a template revision, not new code.
- **ERP values are read, never retyped.** A bound field shows the source record until the document is submitted. A snapshot is then kept, so a finished document never changes.
- **SQL lives in migrations only.** The template designer picks approved source names. It cannot add SQL or code.
- **Rules live in the database.** Hidden buttons are a convenience; each command checks again.
- **Presses are data.** Nothing assumes two presses. A third press or a 9 inch line appears once it exists as a machine.

## Life of a document

`generated > issued > in progress > submitted > to verify > verified > to approve > approved > archived`, with returned, rejected, on hold, cancelled and superseded beside it. An amendment makes a new revision; the old one stays as superseded.

## Screens

Overview, library, one page per document type, generated documents, pending, approvals, print queue, packages and genealogy, archive, audit, schedules, templates with designer, and configuration. The earlier drawing register moved from `/documents` to its own menu entry, `/documents/intelligence`.

## Background work

`documents.worker` runs hourly in the existing job runner. It retries failed creation, runs schedules and flags overdue documents.
