import { FloorApp } from "@/components/modules/floor/floor-app";
import { floorPage } from "@/lib/floor/page-access";

// FS-33: shop-floor home — pick a station.
export default async function FloorHomePage() {
  const p = await floorPage();
  return <FloorApp key={`${p.companyId}:${p.userId}`} companyId={p.companyId} userId={p.userId} userName={p.userName} role={p.role} lang={p.lang} bilingual={p.bilingual} />;
}
