import { redirect } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { CentreNav } from "@/components/modules/documents/centre-nav";
import { getSessionContext } from "@/lib/auth";
import { centreNav } from "@/lib/documents/presentation";

export default async function DocumentsCentreLayout({ children }: { children: ReactNode }) {
  const context = await getSessionContext();
  if (context.dealerId) redirect("/dashboard");
  return <div className="flex flex-col gap-5 lg:flex-row lg:gap-7"><Suspense fallback={<div className="lg:w-56" />}><CentreNav groups={centreNav(context.role)} /></Suspense><div className="min-w-0 flex-1">{children}</div></div>;
}
