import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { entityLink } from "@/lib/entities/registry";
import { createClient } from "@/lib/supabase/server";

export default async function PackedBundlePage({ params }: { params: Promise<{ id: string }> }) {
  const context = await getSessionContext();
  if (!can(context.role, "read", "dispatches")) redirect("/dashboard");
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) notFound();

  const supabase = await createClient();
  const result = await supabase.from("packing_list_items").select("dispatch_id, dispatches!inner(id)")
    .eq("company_id", context.companyId).eq("id", id.data).maybeSingle();
  if (result.error) throw new Error("Could not resolve the packed bundle.");
  const dispatch = entityLink("dispatch", result.data?.dispatch_id);
  if (!dispatch) notFound();
  redirect(`${dispatch.href}?bundle=${id.data}#physical-bundle-manifest`);
}
