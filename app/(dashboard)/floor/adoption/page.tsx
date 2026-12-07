import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { createClient } from "@/lib/supabase/server";
import { floorPage } from "@/lib/floor/page-access";
import { STATIONS, SAFETY_SUPERVISORS } from "@/lib/floor/shop-floor";
import { floorText } from "@/lib/i18n/floor";

const count = z.number().int().nonnegative();
const report = z.object({
  rows: z.array(z.object({
    station: z.enum(STATIONS),
    kind: z.enum(["help_call", "press_tap"]),
    recorded: count,
    timed: count,
    within_hour: count,
  }).refine(row => row.within_hour <= row.timed && row.timed <= row.recorded)),
});
const number = new Intl.NumberFormat("en-IN");

export default async function FloorAdoptionPage() {
  const { lang } = await floorPage(SAFETY_SUPERVISORS);
  const t = floorText(lang);
  const db = await createClient();
  const response = await db.rpc("get_floor_capture_timeliness");
  const parsed = report.safeParse(response.data);

  return <div className="mx-auto max-w-4xl space-y-5">
    <PageHeader title={t("sf.entryTiming")} backHref="/floor" backLabel={t("sf.title")}
      description="Floor entries received over the last 28 days." />
    {response.error || !parsed.success ? <p role="alert" className="rounded-xl bg-amber-50 p-4 text-amber-950">Entry timing could not be loaded. Reload to try again.</p>
      : <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
        <p className="text-sm text-slate-700">Timing starts when the operator taps a press entry or requests help. Missing or out-of-order device timestamps count as unavailable.</p>
        <div className="overflow-x-auto">
          <table className="industrial-table min-w-[36rem]">
            <caption className="sr-only">Floor entries received within an hour, by station and entry type</caption>
            <thead><tr>{["Station", "Entry", "Received", "Within one hour", "Over one hour", "Timing unavailable"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
            <tbody>{parsed.data.rows.map(row => <tr key={`${row.station}:${row.kind}`}>
              <th scope="row">{t(`sf.station.${row.station}`)}</th>
              <td>{row.kind === "press_tap" ? "Press tap" : "New help call"}</td>
              <td>{number.format(row.recorded)}</td><td>{number.format(row.within_hour)}</td>
              <td>{number.format(row.timed - row.within_hour)}</td><td>{number.format(row.recorded - row.timed)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </section>}
  </div>;
}
