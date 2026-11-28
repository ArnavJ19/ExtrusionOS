// Server-side page guards for the events and communication screens. The database gateway (public.fs_comms) re-checks
// every read and write; these only keep a person away from a page their role cannot use. Dealers never reach them.
import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { STAFF_ROLES } from "./commands.ts";

export async function commsPage(roles: readonly string[] = STAFF_ROLES) {
  const context = await getSessionContext();
  if (context.dealerId || !roles.includes(context.role)) redirect("/dashboard");
  return { companyId: context.companyId, userId: context.userId, role: context.role as string, name: context.fullName || context.email || "Signed-in employee" };
}
