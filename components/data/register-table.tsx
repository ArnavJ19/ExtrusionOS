"use client";

import { RegisterViews } from "./register-tools";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn, type DataTableProps } from "./data-table";
import { downloadTableCsv } from "./download-table-csv";

export type RegisterColumn<T> = DataTableColumn<T> & { exportValue: (row: T) => unknown };

export function RegisterTable<T>({ columns, filename, views = false, ...table }: Omit<DataTableProps<T>, "columns" | "mobileColumns"> & {
  columns: RegisterColumn<T>[];
  filename: string;
  /** Offer saved views; the register keeps its filters in the address. */
  views?: boolean;
}) {
  const [hidden, setHidden] = useState<string[]>([]);
  const visible = columns.filter(column => !hidden.includes(column.id));

  function exportPage() {
    downloadTableCsv(filename, visible.map(column => column.header), table.rows.map(row => visible.map(column => column.exportValue(row))));
  }

  return <div className="min-w-0">
    <div className="flex flex-wrap items-start gap-3 border-b p-3">
      <details className="rounded-xl border px-3 text-sm">
        <summary className="flex min-h-10 cursor-pointer items-center font-semibold">Columns</summary>
        <fieldset className="space-y-2 pb-3">
          <legend className="sr-only">Visible columns</legend>
          {columns.slice(1).map(column => <label key={column.id} className="flex items-center gap-2">
            <input type="checkbox" checked={!hidden.includes(column.id)} onChange={event => {
              const checked = event.target.checked;
              setHidden(current => checked ? current.filter(id => id !== column.id) : [...current, column.id]);
            }} />
            {column.header}
          </label>)}
        </fieldset>
      </details>
      <Button type="button" variant="secondary" onClick={exportPage} disabled={!table.rows.length}>Export this page as CSV</Button>
      {views ? <RegisterViews /> : null}
    </div>
    <DataTable {...table} columns={visible} />
  </div>;
}
