// FS-78: the database lists a person can schedule or export: exportable, and readable by their role (the database
// re-checks the list's own role rule when the schedule is saved and again as each recipient when it is sent).
import { getModuleConfig } from "@/components/modules/operations/module-config";
import { can } from "@/lib/auth/permissions";
import { EXPORTABLE_MODULES } from "@/lib/exports/database-export";
import type { UserRole } from "@/types/app";

export function reportModulesFor(role: string) {
  return EXPORTABLE_MODULES.map(key => ({ key, config: getModuleConfig(key) }))
    .filter(({ config }) => can(role as UserRole, "read", config.resource))
    .map(({ key, config }) => ({ key, title: config.databaseTitle }));
}
