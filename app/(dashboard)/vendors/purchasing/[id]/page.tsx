import { notFound, redirect } from "next/navigation";
import { z } from "zod";

export default async function PurchaseOrderRecord({ params }: { params: Promise<{ id: string }> }) {
  const id = z.string().uuid().safeParse((await params).id);
  if (!id.success) notFound();
  redirect(`/vendors/purchasing?order_id=${id.data}`);
}
