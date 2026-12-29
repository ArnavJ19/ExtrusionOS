import { PageNotFound } from "@/components/ui/page-not-found";

export default function DashboardNotFound() {
  return <PageNotFound description="The record may have been removed, or your role may not include it. Search for its number, or go back to the dashboard."
    links={[{ href: "/search", label: "Search records" }, { href: "/dashboard", label: "Dashboard" }]} />;
}
