import { TableLoadingSkeleton } from "@/components/ui/loading-skeleton";

export default function DashboardLoading() {
  return <div role="status" className="space-y-5" aria-busy="true">
    <p className="sr-only">Loading workspace</p>
    <div aria-hidden="true" className="h-8 w-56 max-w-full animate-pulse rounded-lg bg-neutral-200" />
    <TableLoadingSkeleton columns={4} />
  </div>;
}
