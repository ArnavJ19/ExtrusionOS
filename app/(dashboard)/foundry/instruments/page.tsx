import { machineIdentities } from "@/lib/data/record-reads";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { InstrumentRegister } from "@/components/modules/foundry/foundry-registers";
import { DeviceHealthPanel } from "@/components/modules/production/mes";
import { mesAction } from "@/lib/actions/mes";
import { deviceListSchema } from "@/lib/workflow/mes";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export default async function InstrumentsPage({ searchParams }: { searchParams: Promise<{ page?: string; packet?: string }> }) {
  const context = await getSessionContext();
  const { page, packet } = await searchParams;
  const number = Math.min(10000, Math.max(1, Number.parseInt(page ?? "1", 10) || 1));
  const filter = (packet ?? "").trim().replace(/[^A-Za-z0-9.-]/g, "").slice(0, 72);
  const db = await createClient();
  const events = db.from("foundry_instrument_events").select("id,kind,instrument_code,subject_kind,subject_id,packet_id,measured_at,readings", { count: "exact" }).eq("company_id", context.companyId);
  if (filter) events.ilike("packet_id", `%${filter}%`);
  const [devices, readings, machines, health] = await Promise.all([
    db.rpc("list_foundry_instruments", { p_page: number }),
    events.order("measured_at", { ascending: false }).range((number - 1) * 10, number * 10 - 1),
    machineIdentities(db, context.companyId).eq("is_active", true).order("machine_name").limit(50),
    mesAction({ command: "devices.list" })
  ]);
  const deviceHealth = health.success ? deviceListSchema.safeParse(health.data).data : undefined;
  const total = Math.max(devices.data?.total ?? 0, readings.count ?? 0);
  return <div className="space-y-5">
    <PageHeader title="Instrument readings" description="Registered devices, calibration and verified readings." backHref="/foundry" backLabel="Foundry" />
    <form className="flex flex-wrap items-end gap-3"><label className="min-w-44">
      <span className="form-label">Find packet ID</span><input className="form-input" name="packet" defaultValue={filter} /></label>
      <button type="submit" className="rounded-xl border px-4 py-2 text-sm font-bold">Search readings</button></form>
    {[devices, readings, machines].some(item => item.error) ? <p role="alert">Some instrument records could not be loaded.</p> : null}
    {deviceHealth ? <DeviceHealthPanel list={deviceHealth} /> : null}
    <InstrumentRegister role={context.role} devices={devices.data?.devices ?? []} events={readings.data ?? []}
      machines={(machines.data ?? []).map(machine => [machine.id, machine.machine_name])} />
    <nav className="flex gap-3 text-sm font-semibold underline" aria-label="Instrument pages">
      {number > 1 ? <Link href={`?page=${number - 1}&packet=${encodeURIComponent(filter)}`}>Previous</Link> : null}
      {total > number * 10 ? <Link href={`?page=${number + 1}&packet=${encodeURIComponent(filter)}`}>Next</Link> : null}
    </nav>
  </div>;
}
