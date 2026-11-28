import { parseCsv, SheetError } from "../master-data/import/spreadsheet.ts";

function closingAmount(value: string, signed: boolean, row: number) {
  const raw = value.trim();
  if (!raw || raw === "-") return 0;
  const match = /^(?:INR\s*|₹\s*)?([-+]?\d[\d,]*(?:\.\d{1,2})?)\s*(Dr|Cr)?$/i.exec(raw);
  if (!match || (!signed && match[2])) throw new SheetError(`Row ${row} has an invalid closing balance.`);
  const amount = Number(match[1].replaceAll(",", ""));
  if (!Number.isFinite(amount) || Math.abs(amount) >= 10000000000000 || ((!signed || match[2]) && amount < 0)) {
    throw new SheetError(`Row ${row} has an invalid closing balance.`);
  }
  return Math.round(amount * 100) * (match[2]?.toLowerCase() === "cr" ? -1 : 1);
}

export function parseTallyTrialBalance(text: string): Record<string, number> {
  const sheet = parseCsv(text);
  const headers = sheet.headers.map(h => h.toLowerCase().replace(/\s+/g, " ").trim());
  const ledger = headers.findIndex(h => ["ledger", "ledger name", "particulars"].includes(h));
  const debit = headers.findIndex(h => ["closing debit", "closing balance debit", "closing dr"].includes(h));
  const credit = headers.findIndex(h => ["closing credit", "closing balance credit", "closing cr"].includes(h));
  const signed = headers.indexOf("closing balance");
  if (ledger < 0 || ((debit < 0 || credit < 0) && signed < 0)) {
    throw new SheetError("Use Ledger, Closing Debit and Closing Credit columns, or Ledger and Closing Balance.");
  }
  const entries = new Map<string, number>();
  for (const row of sheet.rows) {
    const name = row.cells[ledger].toLowerCase().trim();
    if (!name || ["total", "grand total"].includes(name)) continue;
    if (name.length > 200 || entries.has(name)) {
      throw new SheetError(`Row ${row.row} has a duplicate or invalid ledger name.`);
    }
    const paise = debit >= 0 && credit >= 0
      ? closingAmount(row.cells[debit], false, row.row) - closingAmount(row.cells[credit], false, row.row)
      : closingAmount(row.cells[signed], true, row.row);
    entries.set(name, paise / 100);
  }
  if (!entries.size || entries.size > 10000) throw new SheetError("Include 1 to 10,000 closing ledger balances.");
  return Object.fromEntries(entries);
}
