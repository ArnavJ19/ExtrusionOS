# Document template specification

A template is JSON, version 1: a paper size, blocks and signature lines. The first drafts are written in the short format explained at the top of `lib/documents/parse.ts`.

| Block | Purpose |
|---|---|
| `fields` | Labelled values. With `src`, shown from the ERP. Without it, a person records it |
| `table` | Rows from an approved list or data set, with extra columns to fill in, or blank lines |
| `check` | Yes, No or N/A. Worded so that Yes is always the good answer |
| `note` | Printed instruction |

Types: text, note, number, whole number, money, date, time, date and time, yes/no, choice. Measured values carry a unit.

**Paper:** A4, A5 and A3, portrait or landscape, double-sided cards, and labels.

**Printed on each document:** logo, company, title in English and Hindi, number and revision, template code and revision, department, status, SOP, record, QR code, signature boxes, generation time, and page x of y. The status is words, so it survives a black and white copy.

## Results that say no

- A reading outside its limits cannot be submitted as OK. The limits come from the approved inspection plan.
- "Not OK", "Reject", "Fail", a check answered No, or an acceptance refused is listed on the document as a failed check. That document never opens a control gate, even when approved.

## Changing a template

1. Open Document templates, choose the document and start a revision.
2. Edit it. Only approved sources are offered.
3. Submit it. An owner or administrator approves it. A safety-critical template also needs a competent person's name, qualification and date.
4. The old revision is retired. Documents already made keep the revision they were made with.

To add a new source, edit `lib/documents/sources.ts` and ship a new migration.
