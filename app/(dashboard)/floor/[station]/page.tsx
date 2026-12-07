import { notFound } from "next/navigation";
import { FloorApp } from "@/components/modules/floor/floor-app";
import { floorPage } from "@/lib/floor/page-access";
import { STATIONS, type Station } from "@/lib/floor/shop-floor";

// FS-33: one station, one task at a time (start work, call for help, daily check, report an incident).
export default async function FloorStationPage({ params }: { params: Promise<{ station: string }> }) {
  const { station } = await params;
  if (!(STATIONS as readonly string[]).includes(station)) notFound();
  const p = await floorPage();
  return <FloorApp key={`${p.companyId}:${p.userId}:${station}`} companyId={p.companyId} userId={p.userId} userName={p.userName} role={p.role} lang={p.lang} bilingual={p.bilingual} station={station as Station} />;
}
