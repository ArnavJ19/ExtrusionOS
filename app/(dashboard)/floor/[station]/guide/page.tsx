import { notFound } from "next/navigation";
import { GuidePrint } from "@/app/(dashboard)/tasks/practice/guides/guide-print";
import styles from "@/app/(dashboard)/tasks/practice/guides/guide.module.css";
import { PageHeader } from "@/components/layout/page-header";
import { floorPage } from "@/lib/floor/page-access";
import { floorText } from "@/lib/i18n/floor";
import { stationGuideCheck, stationGuides } from "@/lib/training/station-guides";

export default async function StationGuidePage({ params }: { params: Promise<{ station: string }> }) {
  const { station: requested } = await params;
  if (!Object.hasOwn(stationGuides, requested)) notFound();
  const station = requested as keyof typeof stationGuides;
  const { lang } = await floorPage();
  const en = floorText("en")(`sf.station.${station}`);
  const hi = floorText("hi")(`sf.station.${station}`);
  const stationPath = `/floor/${station}`;

  return <div className="mx-auto max-w-3xl space-y-4">
    <div className="print:hidden"><PageHeader title={floorText(lang)("sf.stationGuide")} backHref={stationPath}
      backLabel={floorText(lang)("sf.back")} actions={<GuidePrint label={floorText(lang)("sf.printGuide")} />} /></div>
    <article className={`${styles.sheet} space-y-4 rounded-2xl border border-slate-200 bg-white p-5 text-slate-950 sm:p-7`}>
      <h2 className="text-xl font-bold">{en} <span lang="hi" className="ml-2">{hi}</span></h2>
      <ol className="list-decimal space-y-3 pl-6 leading-relaxed">
        {stationGuides[station].map(step => <li key={step.en} className="pl-1">
          <p>{step.en}</p><p lang="hi" className="text-slate-700">{step.hi}</p>
        </li>)}
      </ol>
      <div className="border-t border-slate-200 pt-3 font-semibold">
        <p>{stationGuideCheck.en}</p><p lang="hi">{stationGuideCheck.hi}</p>
      </div>
    </article>
  </div>;
}
