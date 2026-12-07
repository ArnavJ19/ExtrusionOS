import { NextResponse } from "next/server";
import { floorShiftJobsSchema } from "@/lib/floor/shift-jobs";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

export async function GET() {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_floor_shift_jobs");
    if (error?.code === "42501") return NextResponse.json({ error: "Access denied." }, { status: 403, headers });
    const snapshot = error ? null : floorShiftJobsSchema.safeParse(data);
    if (snapshot?.success) return NextResponse.json(snapshot.data, { headers });
  } catch {
    // The device can continue to show its last valid snapshot during a service outage.
  }
  return NextResponse.json({ error: "The current shift could not be loaded." }, { status: 503, headers });
}
