"use client";

import { RegisterTools } from "@/components/data/register-tools";
import { useAddressFilters } from "@/lib/hooks/use-address-filters";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataPageLayout, DataTable, DataTablePagination, DataTableToolbar, StatusFilter, type DataTableColumn, type SortDirection } from "@/components/data";
import { createClient } from "@/lib/supabase/browser";
import { useDebounce } from "@/lib/hooks/use-debounce";
import { getErrorMessage } from "@/lib/utils/errors";
import { formatDate, formatWeight } from "@/lib/utils/format";
import { dieStatuses, labelize, type SessionContext } from "@/types/app";
import type { DieListRow } from "./types";
import { customerName, profileLabel } from "./types";

const pageSize = 10;
const sortableColumns = new Set(["die_number", "die_status", "ownership_type", "billet_diameter_required_inch", "last_used_date", "total_production_kg", "created_at"]);

function escapeSearch(value: string) {
  return value.replace(/[%_]/g, "").replace(/,/g, " ").trim();
}

export function DiesDatabaseClient({ context, canCreate, initialStatus = "" }: { context: SessionContext; canCreate: boolean; initialStatus?: string }) {
  const supabase = useMemo(() => createClient(), []);
  const searchParams = useSearchParams();
  const [rows, setRows] = useState<DieListRow[]>([]);
  const { values, page, set, setPage } = useAddressFilters({ q: "", status: "", ownership: "", sort: "created_at", dir: "desc" });
  const { ownership, sort: sortColumn } = values, sortDirection: SortDirection = values.dir === "asc" ? "asc" : "desc";
  const status = (dieStatuses as readonly string[]).includes(values.status) ? values.status : initialStatus && !searchParams.has("status") ? initialStatus : "";
  const search = values.q;
  const setSearch = (value: string) => set("q", value), setStatus = (value: string) => set("status", value), setOwnership = (value: string) => set("ownership", value);
  const debouncedSearch = useDebounce(search, 350);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const profileId = searchParams.get("profile_id") ?? "";
  const customerId = searchParams.get("customer_id") ?? "";

  async function findSearchIds(query: string) {
    if (!query) return { profileIds: [], customerIds: [] };
    const like = `%${query}%`;
    const [profileResult, customerResult] = await Promise.all([
      supabase.from("aluminium_profiles").select("id").eq("company_id", context.companyId).or(`profile_code.ilike.${like},profile_name.ilike.${like}`).limit(50),
      supabase.from("customers").select("id").eq("company_id", context.companyId).or(`customer_name.ilike.${like},company_name.ilike.${like}`).limit(50)
    ]);
    if (profileResult.error) throw profileResult.error;
    if (customerResult.error) throw customerResult.error;
    return { profileIds: (profileResult.data ?? []).map((row: any) => row.id), customerIds: (customerResult.data ?? []).map((row: any) => row.id) };
  }

  async function loadRows() {
    setLoading(true);
    setError(null);
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;
    const query = escapeSearch(debouncedSearch);
    const { profileIds, customerIds } = await findSearchIds(query);

    let request = supabase
      .from("dies")
      .select("id, die_number, die_status, ownership_type, rack_location, total_production_kg, last_used_date, created_at, billet_diameter_required_inch, aluminium_profiles!dies_profile_id_fkey(profile_code, profile_name), customers(customer_name, company_name)", { count: "exact" })
      .eq("company_id", context.companyId);

    if (status) request = request.eq("die_status", status);
    if (ownership) request = request.eq("ownership_type", ownership);
    if (profileId) request = request.eq("profile_id", profileId);
    if (customerId) request = request.eq("customer_id", customerId);
    if (query) {
      const like = `%${query}%`;
      const orParts = [`die_number.ilike.${like}`, `die_status.ilike.${like}`, `rack_location.ilike.${like}`];
      if (profileIds.length) orParts.push(`profile_id.in.(${profileIds.join(",")})`);
      if (customerIds.length) orParts.push(`customer_id.in.(${customerIds.join(",")})`);
      request = request.or(orParts.join(","));
    }

    const { data, error: queryError, count } = await request
      .order(sortableColumns.has(sortColumn) ? sortColumn : "created_at", { ascending: sortDirection === "asc", nullsFirst: false })
      .range(from, to);

    if (queryError) throw queryError;
    setRows((data ?? []) as unknown as DieListRow[]);
    setTotalCount(count ?? null);
  }

  useEffect(() => {
    loadRows().catch((err) => {
      const message = getErrorMessage(err, "Could not load die database");
      setError(message);
      toast.error(message);
    }).finally(() => setLoading(false));
  }, [page, debouncedSearch, status, ownership, sortColumn, sortDirection, profileId, customerId]);

  const columns: DataTableColumn<DieListRow>[] = [
    { id: "die_number", header: "Die Number", mobile: "identity", sortable: true, sticky: true, accessor: (die) => <span className="whitespace-nowrap font-black text-slate-950">{die.die_number}</span> },
    { id: "profile", header: "Profile", mobile: "primary", accessor: (die) => profileLabel(die) },
    { id: "customer", header: "Customer", mobile: "secondary", accessor: (die) => customerName(die) },
    { id: "die_status", header: "Status", mobile: "primary", sortable: true, accessor: (die) => <Badge value={die.die_status} /> },
    { id: "ownership_type", header: "Ownership", mobile: "secondary", sortable: true, accessor: (die) => <Badge value={die.ownership_type} /> },
    { id: "billet_diameter_required_inch", header: "Billet Dia", mobile: "secondary", numeric: true, sortable: true, accessor: (die) => die.billet_diameter_required_inch ? `${die.billet_diameter_required_inch} in` : "Not captured" },
    { id: "rack_location", header: "Rack", mobile: "primary", accessor: (die) => die.rack_location || "Not captured" },
    { id: "last_used_date", header: "Last Used", mobile: "secondary", sortable: true, accessor: (die) => formatDate(die.last_used_date) },
    { id: "total_production_kg", header: "Production", mobile: "secondary", numeric: true, sortable: true, accessor: (die) => <span className="font-bold text-slate-950">{formatWeight(die.total_production_kg)}</span> },
    { id: "created_at", header: "Created", mobile: "secondary", sortable: true, accessor: (die) => formatDate(die.created_at) }
  ];

  return (
    <DataPageLayout
      title="Die Database"
      description="Search, filter, sort, and paginate all die records without crowding the main Dies overview."
      backHref="/dies"
      backLabel="Back to Dies"
      actions={canCreate ? <Link href="/dies/new" className="inline-flex items-center justify-center gap-2 rounded-xl bg-neutral-950 px-4 py-2.5 text-sm font-bold text-white shadow-lg transition hover:bg-neutral-800"><Plus className="h-4 w-4" /> Add Die</Link> : null}
    >
      <DataTableToolbar
        search={search}
        searchPlaceholder="Search die number, profile code, customer, rack..."
        onSearchChange={setSearch}
        filters={(
          <>
            <StatusFilter label="Status" value={status} onChange={setStatus} options={dieStatuses.map((value) => ({ value, label: labelize(value) }))} />
            <StatusFilter label="Ownership" value={ownership} onChange={setOwnership} options={[{ value: "company_owned", label: "Company Owned" }, { value: "customer_owned", label: "Customer Owned" }]} />
            {(status || ownership || search || profileId || customerId) ? <Button type="button" variant="ghost" onClick={() => { setSearch(""); setStatus(""); setOwnership(""); window.history.replaceState(null, "", "/dies/database"); }}>Clear</Button> : null}
          </>
        )}
      />
      {(profileId || customerId) ? <div className="mx-4 mb-3 rounded-2xl border border-orange/20 bg-orange/5 px-4 py-3 text-sm font-bold text-slate-700">Filtered by connected profile/customer. Clear filters to view all dies.</div> : null}
      <RegisterTools>
      <DataTable
        rows={rows}
        columns={columns}
        getRowId={(die) => die.id}
        getRowLabel={(die) => String(die.die_number ?? "")}
        getRowHref={(die) => `/dies/${die.id}`}
        sortColumn={sortColumn}
        sortDirection={sortDirection}
        onSort={(column, direction) => { set("sort", column); set("dir", direction); }}
        isLoading={loading}
        error={error}
        onRetry={() => void loadRows()}
        emptyTitle="No dies found"
        emptyDescription="No die records match this search or filter. Clear filters or add a new die."
        emptyAction={canCreate ? <Link href="/dies/new" className="inline-flex items-center justify-center rounded-xl bg-neutral-950 px-4 py-2.5 text-sm font-bold text-white">Add Die</Link> : null}
      />
      </RegisterTools>
      <DataTablePagination page={page} pageSize={pageSize} totalCount={totalCount} isLoading={loading} onPrevious={() => setPage(Math.max(1, page - 1))} onNext={() => setPage(page + 1)} />
    </DataPageLayout>
  );
}
