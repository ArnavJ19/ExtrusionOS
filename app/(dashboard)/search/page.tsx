import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/layout/page-header";
import { InstantFind } from "@/components/search/instant-find";
import { getSessionContext } from "@/lib/auth";
import { searchIndexedRecords } from "@/lib/entities/search";

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const context = await getSessionContext();
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q.trim().slice(0, 80) : "";
  const initialResult = query ? await searchIndexedRecords(context, query, 80) : null;

  return <div className="space-y-6">
    <PageHeader title="Global Search" description="Find records by number, tag, or name across the modules you can access." />
    <Card><CardContent>
      <InstantFind key={JSON.stringify([context.companyId, context.userId, context.role, query])} initialQuery={query} initialResult={initialResult} />
    </CardContent></Card>
  </div>;
}
