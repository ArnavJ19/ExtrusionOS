// Server-side page guards for the floor and safety screens. The database gateway re-checks every read and write;
// these only keep a person away from a page their role cannot use (dealers never reach the floor).
import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { getFloorPrefs } from "@/lib/i18n/floor-server";
import { FLOOR_READERS } from "./shop-floor.ts";

export async function floorPage(roles: readonly string[] = FLOOR_READERS) {
  const context = await getSessionContext();
  if (context.dealerId || !roles.includes(context.role)) redirect("/dashboard");
  const prefs = await getFloorPrefs();
  return { companyId: context.companyId, userId: context.userId, role: context.role as string, userName: context.fullName || context.email || "Signed-in employee", lang: prefs.lang, bilingual: prefs.bilingual };
}
