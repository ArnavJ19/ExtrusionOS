import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { BorrowList } from "@/components/modules/fs-pending/metal-borrow";
import { getSessionContext } from "@/lib/auth";
import { METAL_BORROW_READERS, METAL_BORROW_WRITERS } from "@/lib/fs-pending/commands";

export default async function BorrowedMetalPage() {
  const context = await getSessionContext();
  if (context.dealerId || !(METAL_BORROW_READERS as readonly string[]).includes(context.role)) redirect("/inventory");
  return <div className="space-y-5">
    <PageHeader title="Borrowed customer metal" description="Job-work metal used for another order, and what must be put back." backHref="/inventory/workflows/customer-metal" backLabel="Customer metal" />
    <BorrowList canRequest={(METAL_BORROW_WRITERS as readonly string[]).includes(context.role)} />
  </div>;
}
