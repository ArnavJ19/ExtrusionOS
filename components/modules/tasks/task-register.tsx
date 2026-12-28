"use client";

import { RegisterTable, type RegisterColumn } from "@/components/data/register-table";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/utils/format";

export type TaskRegisterRow = { id: string; title: string; status: string; priority: string; due_date: string | null };

const columns: RegisterColumn<TaskRegisterRow>[] = [
  { id: "title", header: "Task", accessor: row => row.title, exportValue: row => row.title, mobile: "identity", sticky: true },
  { id: "status", header: "Status", accessor: row => <Badge value={row.status} />, exportValue: row => row.status, mobile: "primary" },
  { id: "priority", header: "Priority", accessor: row => <Badge value={row.priority} />, exportValue: row => row.priority, mobile: "primary" },
  { id: "due", header: "Due date", accessor: row => formatDate(row.due_date), exportValue: row => row.due_date },
];

export function TaskRegister({ rows, page }: { rows: TaskRegisterRow[]; page: number }) {
  return <RegisterTable views rows={rows} columns={columns} filename={`tasks-page-${page}.csv`}
    getRowId={row => row.id} getRowLabel={row => row.title} getRowHref={row => `/tasks/${row.id}`}
    emptyTitle="No matching tasks" emptyDescription="Clear filters or open My Work to see current assignments." />;
}
