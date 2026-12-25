import type { ReactNode } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { tradeText } from "@/lib/trade/server";
/** An entry page: one form, a way back, nothing else. */
export async function EntryPage({ title, description, back, backLabel, children }: { title: string; description?: string; back: string; backLabel: string; children: ReactNode }) {
  const t = await tradeText();
  return <><PageHeader density="compact" title={t(title)} description={description ? t(description) : undefined} backHref={back} backLabel={t(backLabel)} />{children}</>;
}
