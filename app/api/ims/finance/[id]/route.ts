import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { recordsToCsv } from "@/lib/utils/csv";
import { tradeRead } from "@/lib/trade/server";

export const dynamic = "force-dynamic";
/** The entries of one export batch as a journal file for the accounting system. One line per ledger. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = z.string().guid().safeParse((await params).id);
  if (!id.success) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await getSessionContext();
  const r = await tradeRead<any[]>("finance.export", { id: id.data });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 403 });
  const rows = r.data.flatMap(e => e.legs.map((l: any) => ({ Date: e.day, Voucher: e.doc_no ?? "", Entry: String(e.kind).replace(/_/g, " "), Party: e.party ?? "", Ledger: l.ledger, Debit: l.dr ?? "", Credit: l.cr ?? "", Reference: e.id })));
  return new NextResponse(`\ufeff${recordsToCsv(["Date", "Voucher", "Entry", "Party", "Ledger", "Debit", "Credit", "Reference"], rows)}`, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="dealer-journal-${id.data.slice(0, 8)}.csv"`, "Cache-Control": "private, no-store" } });
}
