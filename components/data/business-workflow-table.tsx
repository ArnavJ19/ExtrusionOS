"use client";

import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/utils/format";
import { RegisterTable, type RegisterColumn } from "./register-table";

type WorkflowRow = {
  id: string;
  label: string;
  status: string;
  statusLabel?: string;
  summary?: string | null;
  owner?: string | null;
  dueDate?: string | null;
};

const columns: RegisterColumn<WorkflowRow>[] = [
  { id: "record", header: "Record", accessor: row => row.label, exportValue: row => row.label, sticky: true, mobile: "identity" },
  { id: "status", header: "Status", accessor: row => <Badge value={row.status} label={row.statusLabel} />, exportValue: row => row.statusLabel ?? row.status, mobile: "primary" },
  { id: "summary", header: "Summary", accessor: row => row.summary, exportValue: row => row.summary ?? "", cellClassName: "max-w-lg whitespace-normal", mobile: "primary" },
  { id: "owner", header: "Owner", accessor: row => row.owner ?? "Unassigned", exportValue: row => row.owner ?? "" },
  { id: "date", header: "Date", accessor: row => row.dueDate ? formatDate(row.dueDate) : "Unavailable", exportValue: row => row.dueDate ?? "" },
];

export function BusinessWorkflowTable({ rows, path, page }: { rows: WorkflowRow[]; path: string; page: number }) {
  return <div className="rounded-2xl border border-slate-200 bg-white">
    <RegisterTable views rows={rows} columns={columns} filename={`${path.split("/").at(-1)}-page-${page}.csv`}
      getRowId={row => row.id} getRowLabel={row => row.label}
      getRowHref={row => `${path}/${encodeURIComponent(row.id)}`}
      emptyTitle="No matching records" emptyDescription="Change the filters to see more records." />
  </div>;
}
