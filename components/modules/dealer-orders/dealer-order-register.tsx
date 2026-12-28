"use client";

import { RegisterTable, type RegisterColumn } from "@/components/data/register-table";
import { Badge } from "@/components/ui/badge";
import { formatCurrency, formatDate } from "@/lib/utils/format";

export type DealerOrderRegisterRow = { id: string; kind: "native" | "quote"; order_number: string; dealer_name: string | null;
  customer_name: string | null; quote_number: string | null; status: string; priority: string;
  order_value: number | null; expected_on: string | null; linked_quote: boolean };

const columns: RegisterColumn<DealerOrderRegisterRow>[] = [
  { id: "order", header: "Order", accessor: row => row.order_number, exportValue: row => row.order_number, mobile: "identity", sticky: true },
  { id: "dealer", header: "Dealer", accessor: row => row.dealer_name || "Dealer", exportValue: row => row.dealer_name, mobile: "primary" },
  { id: "customer", header: "Customer", accessor: row => row.customer_name || "—", exportValue: row => row.customer_name },
  { id: "quote", header: "Quote", accessor: row => row.quote_number || (row.linked_quote ? "Linked quotation" : "Manual order"), exportValue: row => row.quote_number },
  { id: "status", header: "Status", accessor: row => <Badge value={row.status} />, exportValue: row => row.status, mobile: "primary" },
  { id: "priority", header: "Priority", accessor: row => <Badge value={row.priority} />, exportValue: row => row.priority },
  { id: "value", header: "Value", accessor: row => formatCurrency(row.order_value), exportValue: row => row.order_value, numeric: true },
  { id: "expected", header: "Expected", accessor: row => formatDate(row.expected_on), exportValue: row => row.expected_on },
];

export function DealerOrderRegister({ rows, page, views }: { rows: DealerOrderRegisterRow[]; page: number; /** Saved views are for staff logins. */ views: boolean }) {
  return <RegisterTable views={views} rows={rows} columns={columns} filename={`dealer-orders-page-${page}.csv`}
    getRowId={row => `${row.kind}:${row.id}`} getRowLabel={row => row.order_number}
    getRowHref={row => row.kind === "native" ? `/dealer-orders/${row.id}` : `/dealer-orders/quote-orders/${row.id}`}
    emptyTitle="No matching dealer orders" emptyDescription="Clear the filters or create a dealer order to get started." />;
}
