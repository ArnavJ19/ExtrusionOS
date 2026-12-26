import { PageNotFound } from "@/components/ui/page-not-found";

export default function NotFound() {
  return <main className="min-h-screen bg-[#f7f7f8] pt-[12vh]"><PageNotFound description="The address may be mistyped, or the page may have moved." links={[{ href: "/dashboard", label: "Go to the home page" }]} /></main>;
}
