import { NextResponse } from "next/server";
import { getSessionContext } from "@/lib/auth";
import { parseSpreadsheet, SheetError } from "@/lib/master-data/import/spreadsheet";
import { accessoryTemplate, readAccessoryList } from "@/lib/trade/accessory-list";
import { can } from "@/lib/trade/model";
import { tradeContext } from "@/lib/trade/server";

export const dynamic = "force-dynamic";
const MAX = 2 * 1024 * 1024, no = (error: string, status: number) => NextResponse.json({ error }, { status });
const allowed = async () => { await getSessionContext(); const ctx = await tradeContext(); return ctx.ok && Boolean(ctx.data.unit) && can(ctx.data, "master"); };
/** The empty list, with one example row. */
export async function GET() {
  if (!await allowed()) return no("Your role at this dealer does not allow this.", 403);
  return new NextResponse(accessoryTemplate(), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="accessories.csv"', "Cache-Control": "private, no-store" } });
}
/** Reads an Excel or CSV list into rows. Nothing is saved here: the page sends the rows to the database to be checked. */
export async function POST(request: Request) {
  try {
    if (!await allowed()) return no("Your role at this dealer does not allow this.", 403);
    if (Number(request.headers.get("content-length")) > MAX + 8192) return no("Choose a file under 2 MB.", 413);
    const file = (await request.formData()).get("file"); if (!(file instanceof File) || !file.size || file.size > MAX) return no("Choose a file under 2 MB.", 400);
    const list = readAccessoryList(parseSpreadsheet(file.name, Buffer.from(await file.arrayBuffer())));
    if (!list.rows.length) return no("The list has no rows under its headings.", 400);
    if (list.rows.length > 500) return no("A list holds 1 to 500 rows", 400);
    return NextResponse.json(list);
  } catch (e) { return no(e instanceof SheetError ? e.message : "The file could not be read. Save it as .xlsx or .csv and try again.", 400); }
}
