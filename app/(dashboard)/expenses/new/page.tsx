import { ManualExpenseForm } from "@/components/modules/financials/manual-expense-form";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";

export default async function NewExpensePage() {
  const context = await getSessionContext();
  if (!can(context.role, "create", "financials")) redirect("/expenses");
  return <ManualExpenseForm companyId={context.companyId} />;
}
