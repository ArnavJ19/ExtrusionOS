import { redirect } from "next/navigation";

export default async function DieIntelligencePage({ searchParams }: { searchParams: Promise<{ die?: string }> }) {
  const { die } = await searchParams;
  if (typeof die === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(die)) {
    redirect(`/dies/${die}`);
  }
  redirect("/dies#die-health");
}
