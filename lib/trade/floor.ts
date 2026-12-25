// Words and small rules of the warehouse floor. The database decides again what a scanned label is.
export const MOST_CODES = 500;
export const AUDIT_RESULTS = [["found", "Found", "bg-emerald-100 text-emerald-900"], ["missing", "Missing", "bg-rose-100 text-rose-900"], ["misplaced", "Misplaced", "bg-amber-100 text-amber-950"], ["unknown", "Unknown code", "bg-slate-200 text-slate-900"]] as const;
export const PROBLEM_KINDS = [["damaged", "Damaged"], ["short", "Short quantity"], ["wrong_profile", "Wrong profile"], ["other", "Something else"]] as const;
export const problemLabel = (k: string) => PROBLEM_KINDS.find(x => x[0] === k)?.[1] ?? k;

type Expected = { id: string; lot_code: string; tokens: string[] };
/** The expected bundle a label belongs to: its printed code, or the token inside the QR code. */
export const rackHit = <T extends Expected>(expected: readonly T[], code: string): T | undefined => expected.find(l => l.lot_code === code.trim().toUpperCase() || l.tokens.includes(code.trim()));

export const LATE_KINDS = [["transfer_late", "Transfers"], ["receipt_open", "Receipts not finished"], ["dispatch_unreceived", "Omalco dispatches"], ["bundles_off_rack", "Bundles without a rack"], ["dispute_old", "Disputes"], ["order_late", "Orders"], ["approval_waiting", "Approvals"]] as const;
export const lateLabel = (k: string) => LATE_KINDS.find(x => x[0] === k)?.[1] ?? k;
export const FLAG_KINDS = [["corrections_by_person", "Many corrections by one person"], ["rack_differences", "A rack that is often wrong"], ["large_sale_line", "Unusually large sale line"], ["label_reprints", "Label printed again"]] as const;
export const flagLabel = (k: string) => FLAG_KINDS.find(x => x[0] === k)?.[1] ?? k;
/** What the nightly stock check can find, as the report of the same figures names it. */
export const CHECK_NAMES = ["Bundle differs from the ledger", "Over-reserved bundle", "Movement chain broken", "Valued quantity differs from stock", "Invoice without a stock issue", "In transit on no open transfer", "Unbalanced accounting entry"];

export type FloorJob = { key: string; href: string; label: string; count: number };
/** Floor mode: only the jobs this person may do, each with what is waiting. Every button opens the ordinary screen. */
export function floorJobs(can: (...caps: string[]) => boolean, waiting: Record<string, number> = {}): FloorJob[] {
  const jobs: [string, string, string, string][] = [["scan", "/ims/scan", "Scan", "view"], ["receive", "/ims/documents?type=receipt", "Receive material", "receive"], ["racks", "/ims/putaway", "Put on racks", "move"], ["sell", "/ims/counter", "Sell", "sell"], ["pick", "/ims/picking", "Pick an order", "pick"], ["send", "/ims/documents?type=transfer", "Send stock", "transfer"], ["find", "/ims/availability", "Find stock", "view"], ["missing", "/ims/alerts", "Look for a bundle", "count"], ["report", "/ims/problems/new", "Report a problem", "view"]];
  return jobs.filter(([key, , , cap]) => can(cap) && (key !== "missing" || Number(waiting.missing) > 0)).map(([key, href, label]) => ({ key, href, label, count: Number(waiting[key] ?? 0) }));
}
