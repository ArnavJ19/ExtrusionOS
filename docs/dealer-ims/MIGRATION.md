# Moving an earlier system's data into a dealer

Written for the Om Udyog Inventory Management System. The data goes into one dealer, named by its short code.

The tool is [`scripts/ims-legacy.mjs`](../../scripts/ims-legacy.mjs). It only reads the earlier system, and it never posts stock: posting happens on the Data migration screen after a dry run and a second person's approval.

## Steps

| Step | Who | What happens |
|---|---|---|
| 1. `export <empty folder>` | Technical administrator | Copies every table by GET requests, checks that each count is complete, writes a manifest with a SHA-256 of each file. An existing folder is never overwritten |
| 2. `plan <folder>` | Same | Offline. Lists what becomes live, what becomes a record, what stays in the backup, and the totals |
| 3. `load <folder> --dealer OU` | Omalco owner or admin login | Sends the rows to a new import. No stock is posted |
| 4. Dry run | Same person, on the screen | Checks every row and gives a reason for each problem. Repeat until the differences are explained |
| 5. Approve | A different owner or admin | Refused to the person who loaded it. Rows with errors need a written reason |
| 6. Stop the earlier system | Owner | Make it read-only. The apply step asks for this confirmation |
| 7. Apply | Owner or admin | One posting. If the pieces do not equal the checked total, nothing is written |

The commands and the environment variables each step needs are at the top of the script.

## What becomes what

| Earlier data | Becomes |
|---|---|
| Profiles, aliases, stock lengths | Products, joined to the shared profile master by section number |
| Customers | The dealer's own customers |
| Racks and their QR codes | Locations; the printed codes keep working |
| Bundles with pieces | Opening stock with the same bundle code, both printed QR codes, rack, status and date |
| Price rules without site or quantity limits | Prices. The others are listed to enter by hand |
| Sales, receipts, transfers, counts, disputes, movements, audit entries | Read-only records under Earlier system records |
| Factory-site stock | A record only: it is Omalco's stock |
| Logins, PINs, device keys, push subscriptions | Not copied. They stay in the backup |

Nothing is invented. A missing weight is shown as calculated, a missing GST rate stays missing, the cost of opening stock is unknown until finance enters it, and past movements are not recreated in the live ledger. New numbers continue above the highest old ones, because both systems print the same style.

## Rehearsal, 24 December 2026

Run on a throwaway local database with a real backup of the earlier system. The sections were added to a synthetic profile master first, so this proves the method and not the live master data. The figures themselves are business data and are not kept in this public repository.

| Check | Result |
|---|---|
| Rows with errors | None |
| Pieces in the backup, in the dry run and after posting | Equal |
| Weight after posting against the backup | Equal, except for one bundle that never had a weight. It is posted as calculated and marked so |
| Ledger faults after posting | None |
| Old labels and bundle codes that open the right bundle | All |

That backup lacks the table of number sequences, so the last numbers were read from the documents. A new export is needed for the cutover, and this rehearsal must be repeated with it.

Repeat it with [`scripts/ims-rehearsal.mjs`](../../scripts/ims-rehearsal.mjs).

## Rollback

Before step 7 there is nothing to undo: abandon the import. After step 7 the ledger is append-only, so an import is not deleted. If the figures are wrong on the first day, before any new posting, restore the database from the point-in-time backup taken just before step 7 and reopen the earlier system. After new postings, correct single bundles through counts or corrections.

Do not let people post in both systems. The earlier one stays read-only, for reference.
