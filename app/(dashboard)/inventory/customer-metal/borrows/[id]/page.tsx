import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { BorrowDetail } from "@/components/modules/fs-pending/metal-borrow";
import { RecordHistory } from "@/components/modules/shared/record-history";
import { getSessionContext } from "@/lib/auth";
import { METAL_BORROW_READERS } from "@/lib/fs-pending/commands";

export default async function BorrowedMetalRecordPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.string().guid().safeParse(id).success) notFound();
  const context = await getSessionContext();
  if (context.dealerId || !(METAL_BORROW_READERS as readonly string[]).includes(context.role)) redirect("/inventory");
  return <div className="mx-auto max-w-4xl space-y-5">
    <PageHeader title="Borrowed customer metal" backHref="/inventory/customer-metal/borrows" backLabel="Borrowed metal" />
    <BorrowDetail id={id} />
    <RecordHistory type="customer_metal_borrow" id={id} />
  </div>;
}
