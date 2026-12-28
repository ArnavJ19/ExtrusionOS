import { NextResponse } from "next/server";
import { floorShiftJobsSchema, floorStationWorkSchema } from "@/lib/floor/shift-jobs";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

/** The press job list, or with ?station= the work list of another station. */
export async function GET(request: Request) {
  const requested = new URL(request.url).searchParams.get("station");
  const station = floorStationWorkSchema.shape.station.safeParse(requested);
  if (requested !== null && !station.success) return NextResponse.json({ error: "Choose a station." }, { status: 400, headers });
  try {
    const supabase = await createClient();
    const { data, error } = station.success
      ? await supabase.rpc("get_floor_station_work", { p_station: station.data })
      : await supabase.rpc("get_floor_shift_jobs");
    if (error?.code === "42501") return NextResponse.json({ error: "Access denied." }, { status: 403, headers });
    const snapshot = error ? null : (station.success ? floorStationWorkSchema : floorShiftJobsSchema).safeParse(data);
    if (snapshot?.success) return NextResponse.json(snapshot.data, { headers });
  } catch {
    // The device can continue to show its last valid snapshot during a service outage.
  }
  return NextResponse.json({ error: "The current shift could not be loaded." }, { status: 503, headers });
}
