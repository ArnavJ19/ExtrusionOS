# Document generation engine

`lib/documents/pdf.ts` draws every document on the server with `pdf-lib` and the ERP's existing Unicode text kit. No language model is involved. The same input gives the same page.

| Request to `/api/pdf/documents` | Result |
|---|---|
| `?code=EXT-02` | Blank form, or a specimen for an unreviewed safety template |
| `?code=RPR-06&from=…&to=…&format=pdf\|xlsx\|csv` | Live report |
| `?id=<document>` | One numbered document |
| `?package=production&id=<job>&format=pdf\|zip\|xlsx` | Every document of one record that the reader may open |

## Ways to create a document

1. **Blank** from the library. It has no number and says so.
2. **Pre-filled** from a record. Measurements stay empty until someone records them.
3. **Automatic** from an ERP event.
4. **Scheduled** for the last complete period.
5. **Contingency:** numbered blanks issued ahead of an outage, typed in later under the same number with the original times. A second document for the same record is questioned.

## Honesty rules

- A missing value prints as empty, never as zero. "Not weighed" is not 0 kg.
- A hidden amount says it is hidden.
- INCOMPLETE, NOT VERIFIED, PROVISIONAL or SPECIMEN is printed across the page until it no longer applies.
- Spreadsheet cells that start like a formula are written as text.

## Not included

- Reading values from scanned paper. Someone types them, and the scan is kept as evidence.
- Drafts saved on a phone without a connection. Use numbered blanks.
- Email delivery.
