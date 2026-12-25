import { NextResponse } from "next/server";
import { getSessionContext } from "@/lib/auth";
import { tradeCommandAction } from "@/lib/actions/trade";

export const dynamic = "force-dynamic";
/** Entries that waited on a device. The same command path as the screens; a fixed address, so an entry survives an app update. */
export async function POST(request: Request) {
  await getSessionContext();
  return NextResponse.json(await tradeCommandAction(await request.json().catch(() => null)), { headers: { "cache-control": "no-store" } });
}
