// FS-78: one Excel sheet from a module database list, with the columns the person's role may read (the same
// rule the list page uses) and number/date formats taken from the column types.
import { getModuleConfig, type ColumnConfig, type ModuleKey } from "@/components/modules/operations/module-config";
import { resolveColumnLayout } from "@/lib/preferences/table-columns";
import type { UserRole } from "@/types/app";
import type { XlsxColumn, XlsxKind, XlsxSheet } from "./xlsx.ts";

import { EXPORTABLE_MODULES, isExportableModule } from "./exportable-modules.ts";

export { EXPORTABLE_MODULES, isExportableModule };
// Every exportable list is a module of the database pages (checked by the type below).
const _sameKeys: readonly ModuleKey[] = EXPORTABLE_MODULES;
void _sameKeys;

function pathValue(row: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => {
    if (Array.isArray(value)) return (value[0] as Record<string, unknown> | undefined)?.[key];
    return (value as Record<string, unknown> | null | undefined)?.[key];
  }, row);
}

function kindFor(column: ColumnConfig): XlsxKind {
  if (column.type === "currency") return "currency";
  if (column.type === "weight") return "weight";
  if (column.type === "number") return "number";
  if (column.type === "date") return /(_at|timestamp)$/.test(column.path) ? "datetime" : "date";
  return "text";
}

export function moduleTitle(moduleKey: ModuleKey) {
  return getModuleConfig(moduleKey).databaseTitle;
}

export function databaseSheet(moduleKey: ModuleKey, role: UserRole, rows: Record<string, unknown>[], title?: string): XlsxSheet {
  const config = getModuleConfig(moduleKey);
  const { permittedColumns } = resolveColumnLayout(moduleKey, role, config.columns, undefined);
  const columns: XlsxColumn[] = permittedColumns.map(c => ({ header: c.header, kind: kindFor(c) }));
  const data = rows.map(row => permittedColumns.map(c => {
    const value = pathValue(row, c.path) ?? (c.path.endsWith("company_name") ? pathValue(row, c.path.replace("company_name", "customer_name")) : null);
    if (typeof value === "boolean") return value ? "Yes" : "No";
    if (c.type === "badge" && typeof value === "string") return value.replace(/_/g, " ");
    return value;
  }));
  return { name: config.title, columns, rows: data, title };
}

export function exportFileName(moduleKey: ModuleKey, at = new Date()) {
  const day = new Date(at.getTime() + 330 * 60000).toISOString().slice(0, 10);
  return `${getModuleConfig(moduleKey).title.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${day}.xlsx`;
}
