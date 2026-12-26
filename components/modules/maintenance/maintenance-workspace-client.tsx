"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RecordMedia } from "@/components/modules/floor/media-capture";
import { AlertTriangle, Calendar, CircleDot, Clock, DollarSign, Plus, X } from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { createClient } from "@/lib/supabase/browser";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { maintenanceBillUploadRules, validateUploadFile } from "@/lib/validations/uploads";
import { pressReasonLabel } from "@/lib/press/asset-performance";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";
import { formatCompactCurrency, formatCurrency } from "@/lib/utils/format";
import { maintenanceChargePaise, maintenanceSpareAmount, maintenanceSpareThousandths } from "@/lib/calculations/maintenance-amounts";
import { prepareMaintenanceBillAction, resolveMaintenanceBreakdownAction, reverseMaintenanceSpareUsageAction, saveMaintenanceRecordAction, updateMaintenanceSpareMinimumAction } from "@/lib/actions/maintenance";
import { MaintenanceSpareReview } from "./maintenance-spare-review";

type Schedule = {
  id: string;
  machine_id: string;
  machine_type: string;
  maintenance_type: string;
  description: string | null;
  frequency_type: string;
  next_due_date: string;
  assigned_to: string | null;
  status: string;
};

type SparePart = {
  id: string;
  part_code: string;
  part_name: string;
  machine_type: string | null;
  unit: string;
  current_stock: number;
  reorder_level: number;
  is_critical: boolean;
  average_rate: number;
  location: string | null;
};

type SpareUsage = {
  id: string;
  breakdown_id: string;
  spare_part_id: string;
  quantity_used: number;
  amount: number;
  part_code: string;
  part_name: string;
  unit: string;
};

type Breakdown = {
  id: string;
  machine_id: string;
  machine_ref_id: string | null;
  machine_type: string;
  failure_category: string;
  breakdown_date: string;
  start_time: string | null;
  end_time: string | null;
  downtime_minutes: number;
  issue_description: string;
  root_cause: string | null;
  action_taken: string | null;
  spare_parts_used: string | null;
  cost: number;
  status: string;
  reported_by: string | null;
  resolved_by: string | null;
  vendor_name: string | null;
  bill_number: string | null;
  bill_storage_bucket: string | null;
  bill_storage_path: string | null;
  bill_file_url: string | null;
  usage: SpareUsage[];
};

const MACHINE_LABELS: Record<string, string> = {
  extrusion_press: "Extrusion Press",
  billet_heater: "Billet Heater",
  aging_oven: "Aging Oven",
  puller: "Puller",
  stretcher: "Stretcher",
  cutting_machine: "Cutting Machine",
  powder_coating_line: "Powder Coating",
  anodizing_line: "Anodizing Line",
  compressor: "Compressor",
  packing_equipment: "Packing Equipment",
  other: "Other",
};

const STATUS_STYLE: Record<string, string> = {
  scheduled: "bg-blue-100 text-blue-800",
  in_progress: "bg-amber-100 text-amber-800",
  completed: "bg-green-100 text-green-800",
  overdue: "bg-red-100 text-red-800",
  cancelled: "bg-slate-100 text-slate-700",
  open: "bg-red-100 text-red-800",
  resolved: "bg-green-100 text-green-800",
  recurring: "bg-purple-100 text-purple-800",
};

type MachineOption = { id: string; machine_name: string | null; machine_code: string | null; machine_type: string | null; status: string | null };

// Breakdown and schedule machine types use the maintenance vocabulary.
const maintenanceMachineType = (type: string | null | undefined) => (type === "packing_station" ? "packing_equipment" : type && type !== "other" ? type : "other");

export function MaintenanceWorkspaceClient({ canReverseSpareUsage, breakdownId, children }: { canReverseSpareUsage: boolean; breakdownId?: string; children?: ReactNode }) {
  const supabase = createClient();
  const savingRef = useRef(false);
  const attempt = useRef<{ fingerprint: string; id: string; file: File | null; path: string | null } | null>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [tab, setTab] = useState<"schedules" | "breakdowns" | "spares">(breakdownId ? "breakdowns" : "schedules");
  const [showForm, setShowForm] = useState(false);
  const [formMode, setFormMode] = useState<"schedule" | "breakdown">("schedule");
  const [selectedBreakdown, setSelectedBreakdown] = useState<Breakdown | null>(null);
  const [reverseUsageId, setReverseUsageId] = useState<string | null>(null);
  const [reverseReason, setReverseReason] = useState("");
  const [reviewPart, setReviewPart] = useState<SparePart | null>(null);
  const [filterStatus, setFilterStatus] = useState("all");

  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [breakdowns, setBreakdowns] = useState<Breakdown[]>([]);
  const [spareParts, setSpareParts] = useState<SparePart[]>([]);
  const [machines, setMachines] = useState<MachineOption[]>([]);
  // Older rows hold a machine code, newer ones the machine id: show the name in both cases.
  const machineLabel = (value: string) => machines.find((machine) => machine.id === value || machine.machine_code === value)?.machine_name ?? value;

  const [fMachine, setFMachine] = useState("");
  const [fMachineType, setFMachineType] = useState("extrusion_press");
  const [fMaintenanceType, setFMaintenanceType] = useState("preventive");
  const [fDescription, setFDescription] = useState("");
  const [fFrequency, setFFrequency] = useState("monthly");
  const [fDueDate, setFDueDate] = useState(() => getBusinessDateBoundaries().today);
  const [fAssignedTo, setFAssignedTo] = useState("");

  const [bIssue, setBIssue] = useState("");
  const [failureCategory, setFailureCategory] = useState("unspecified");
  const [spareEdit, setSpareEdit] = useState<string | null>(null);
  const [bRootCause, setBRootCause] = useState("");
  const [bActionTaken, setBActionTaken] = useState("");
  const [bCost, setBCost] = useState("");
  const [bVendor, setBVendor] = useState("");
  const [bBillNumber, setBBillNumber] = useState("");
  const [bBillFile, setBBillFile] = useState<File | null>(null);
  const [bSparePartId, setBSparePartId] = useState("");
  const [bSpareQty, setBSpareQty] = useState("");

  const loadData = async (openLinkedBreakdown = false) => {
    setLoading(true);
    setErrorMessage("");

    const breakdownQuery = supabase.from("breakdown_logs").select("id,machine_id,machine_ref_id,machine_type,breakdown_date,failure_category,start_time,end_time,downtime_minutes,issue_description,root_cause,action_taken,spare_parts_used,cost,status,reported_by,resolved_by,vendor_name,bill_number,bill_storage_bucket,bill_storage_path,bill_file_url");
    const usageQuery = supabase.from("breakdown_spare_part_usage").select("id,breakdown_id,spare_part_id,quantity_used,amount,maintenance_spare_parts!fs_spare_usage_part_fk(part_code,part_name,unit)");
    const [schedulesResult, breakdownsResult, sparePartsResult, usageResult, machinesResult] = await Promise.all([
      supabase.from("maintenance_schedules").select("id,machine_id,machine_type,maintenance_type,description,frequency_type,next_due_date,assigned_to,status").order("next_due_date", { ascending: true }).limit(300),
      (breakdownId ? breakdownQuery.eq("id", breakdownId) : breakdownQuery).order("breakdown_date", { ascending: false }).limit(300),
      supabase.from("maintenance_spare_parts").select("id,part_code,part_name,machine_type,unit,current_stock,reorder_level,is_critical,average_rate,location").eq("is_active", true).order("part_name", { ascending: true }).limit(300),
      (breakdownId ? usageQuery.eq("breakdown_id", breakdownId) : usageQuery).order("created_at", { ascending: false }).limit(1000),
      supabase.from("machines").select("id, machine_name, machine_code, machine_type, status").order("machine_name", { ascending: true }).limit(300),
    ]);
    setMachines((machinesResult.data ?? []) as MachineOption[]);

    if (schedulesResult.error) setErrorMessage(schedulesResult.error.message);
    if (breakdownsResult.error) setErrorMessage((prev) => prev || breakdownsResult.error.message);
    if (sparePartsResult.error) setErrorMessage((prev) => prev || sparePartsResult.error.message);
    if (usageResult.error) setErrorMessage((prev) => prev || usageResult.error.message);

    const usageByBreakdown = new Map<string, SpareUsage[]>();
    for (const raw of (usageResult.data ?? []) as any[]) {
      const usage: SpareUsage = {
        id: String(raw.id),
        breakdown_id: String(raw.breakdown_id),
        spare_part_id: String(raw.spare_part_id),
        quantity_used: Number(raw.quantity_used ?? 0),
        amount: Number(raw.amount ?? 0),
        part_code: String(raw.maintenance_spare_parts?.part_code ?? ""),
        part_name: String(raw.maintenance_spare_parts?.part_name ?? ""),
        unit: String(raw.maintenance_spare_parts?.unit ?? "pcs"),
      };
      const arr = usageByBreakdown.get(usage.breakdown_id) ?? [];
      arr.push(usage);
      usageByBreakdown.set(usage.breakdown_id, arr);
    }

    setSchedules(
      ((schedulesResult.data ?? []) as any[]).map((row) => ({
        id: String(row.id),
        machine_id: String(row.machine_id ?? ""),
        machine_type: String(row.machine_type ?? "other"),
        maintenance_type: String(row.maintenance_type ?? "preventive"),
        description: row.description ?? null,
        frequency_type: String(row.frequency_type ?? "monthly"),
        next_due_date: String(row.next_due_date ?? ""),
        assigned_to: row.assigned_to ?? null,
        status: String(row.status ?? "scheduled"),
      })),
    );

    const currentBreakdowns = ((breakdownsResult.data ?? []) as any[]).map((row) => ({
        id: String(row.id),
        machine_id: String(row.machine_id ?? ""),
        machine_ref_id: row.machine_ref_id ?? null,
        machine_type: String(row.machine_type ?? "other"),
        breakdown_date: String(row.breakdown_date ?? ""),
        failure_category: row.failure_category ?? "unspecified",
        start_time: row.start_time ?? null,
        end_time: row.end_time ?? null,
        downtime_minutes: Number(row.downtime_minutes ?? 0),
        issue_description: String(row.issue_description ?? ""),
        root_cause: row.root_cause ?? null,
        action_taken: row.action_taken ?? null,
        spare_parts_used: row.spare_parts_used ?? null,
        cost: Number(row.cost ?? 0),
        status: String(row.status ?? "open"),
        reported_by: row.reported_by ?? null,
        resolved_by: row.resolved_by ?? null,
        vendor_name: row.vendor_name ?? null,
        bill_number: row.bill_number ?? null,
        bill_storage_bucket: row.bill_storage_bucket ?? null,
        bill_storage_path: row.bill_storage_path ?? null,
        bill_file_url: row.bill_file_url ?? null,
        usage: usageByBreakdown.get(String(row.id)) ?? [],
    }));
    setBreakdowns(currentBreakdowns);
    if (openLinkedBreakdown && breakdownId && currentBreakdowns.length) setSelectedBreakdown(currentBreakdowns[0]);

    setSpareParts(
      ((sparePartsResult.data ?? []) as any[]).map((row) => ({
        id: String(row.id),
        part_code: String(row.part_code ?? ""),
        part_name: String(row.part_name ?? ""),
        machine_type: row.machine_type ?? null,
        unit: String(row.unit ?? "pcs"),
        current_stock: Number(row.current_stock ?? 0),
        reorder_level: Number(row.reorder_level ?? 0),
        is_critical: row.is_critical === true,
        average_rate: Number(row.average_rate ?? 0),
        location: row.location ?? null,
      })),
    );

    setLoading(false);
  };

  useEffect(() => {
    loadData(true);
  }, []);

  const filteredSchedules = useMemo(() => schedules.filter((row) => filterStatus === "all" || row.status === filterStatus), [schedules, filterStatus]);

  const openBreakdowns = breakdowns.filter((row) => row.status === "open" || row.status === "in_progress").length;
  const overdueCount = schedules.filter((row) => row.status === "overdue").length;
  const totalDowntimeHours = breakdowns.reduce((sum, row) => sum + row.downtime_minutes, 0) / 60;
  const totalCost = breakdowns.reduce((sum, row) => sum + row.cost, 0);
  const lowSpareParts = spareParts.filter((part) => part.current_stock <= part.reorder_level).length;
  const selectedPart = spareParts.find((part) => part.id === bSparePartId);
  const expectedSpareAmount = selectedPart ? maintenanceSpareAmount(bSpareQty, selectedPart.average_rate) : null;

  const openScheduleForm = () => {
    setFormMode("schedule");
    setShowForm(true);
    setErrorMessage("");
  };

  const openBreakdownForm = () => {
    setFormMode("breakdown");
    setShowForm(true);
    setErrorMessage("");
  };

  const runSave = async (operation: () => Promise<void>) => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setErrorMessage("");
    try {
      await operation();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not save the maintenance change.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const resolveBreakdown = (breakdown: Breakdown) => runSave(async () => {
    const result = await resolveMaintenanceBreakdownAction(breakdown.id);
    if (!result.success) throw Error(result.error);
    setSelectedBreakdown(null);
    await loadData();
  });

  const returnSpareUsage = (usage: string) => runSave(async () => {
    const result = await reverseMaintenanceSpareUsageAction({ usage, reason: reverseReason });
    if (!result.success) throw Error(result.error);
    setReverseUsageId(null);
    setReverseReason("");
    setSelectedBreakdown(null);
    await loadData();
  });

  const handleSave = (event: React.FormEvent) => {
    event.preventDefault();
    return runSave(async () => {
      const common = {
        machine_id: fMachine,
        machine_type: fMachineType,
      };
      const details = formMode === "schedule" ? {
        ...common, kind: "schedule", maintenance_type: fMaintenanceType, description: fDescription,
        frequency: fFrequency, due_date: fDueDate, assigned_to: fAssignedTo,
      } : {
        ...common, kind: "breakdown", issue: bIssue, failure_category: failureCategory, root_cause: bRootCause, action_taken: bActionTaken,
        cost: bCost, vendor: bVendor, bill_number: bBillNumber, bill_path: null as string | null,
        spare_id: bSparePartId || null, spare_quantity: bSpareQty,
      };
      const file = formMode === "breakdown" ? bBillFile : null;
      if (formMode === "breakdown") {
        const paise = maintenanceChargePaise(bCost);
        const quantity = maintenanceSpareThousandths(bSpareQty);
        if (paise === null) throw Error("Enter a valid, nonnegative external charge.");
        if (quantity === null || (quantity > 0) !== Boolean(bSparePartId)) {
          throw Error("Select a spare and enter a positive quantity with at most three decimal places.");
        }
        if (paise > 0 && !bBillNumber.trim() && !file) throw Error("Enter a bill number or upload the repair bill.");
      }
      const fingerprint = JSON.stringify(details);
      if (!attempt.current || attempt.current.fingerprint !== fingerprint || attempt.current.file !== file) {
        attempt.current = { fingerprint, id: crypto.randomUUID(), file, path: null };
      }
      const request = attempt.current;
      if (file && !request.path) {
        const validation = validateUploadFile(file, maintenanceBillUploadRules);
        if (!validation.ok) throw Error(validation.error ?? "Select a valid maintenance bill.");
        const prepared = await prepareMaintenanceBillAction({
          request: request.id, name: file.name, size: file.size, type: file.type,
        });
        if (!prepared.success) throw Error(prepared.error);
        const { error: uploadError } = await supabase.storage.from("maintenance-bills").upload(prepared.path, file, { upsert: false });
        if (uploadError) throw Error(uploadError.message);
        request.path = prepared.path;
      }
      if ("bill_path" in details) details.bill_path = request.path;
      const result = await saveMaintenanceRecordAction({ ...details, request: request.id });
      if (!result.success) throw Error(result.error);
      attempt.current = null;
      setTab(formMode === "schedule" ? "schedules" : "breakdowns");
      setShowForm(false);
      setFMachine("");
      setFDescription("");
      setFAssignedTo("");
      setBIssue("");
      setFailureCategory("unspecified");
      setBRootCause("");
      setBActionTaken("");
      setBCost("");
      setBVendor("");
      setBBillNumber("");
      setBBillFile(null);
      setBSparePartId("");
      setBSpareQty("");
      await loadData();
    });
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Machine Maintenance" description="Schedules, breakdown logs, bill proof validation, and spare-part stock usage from live data."
        actions={!breakdownId ? <>
          <Button onClick={openBreakdownForm} className="gap-2 bg-neutral-950 text-white hover:bg-neutral-800">
            <Plus className="h-4 w-4" />
            Log Breakdown
          </Button>
          <Button onClick={openScheduleForm} className="gap-2 bg-slate-900 text-white hover:bg-slate-800">
            <Plus className="h-4 w-4" />
            Add Schedule
          </Button>
        </> : null} />
      {children}

      {errorMessage && !showForm && !selectedBreakdown ? <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{errorMessage}</div> : null}

      <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
        <Metric label="Overdue" value={overdueCount.toString()} icon={AlertTriangle} />
        <Metric label="Open Breakdowns" value={openBreakdowns.toString()} icon={CircleDot} />
        <Metric label="Downtime (hrs)" value={formatFixedDecimal(totalDowntimeHours, 1)} icon={Clock} />
        <Metric label="Maint Cost" value={formatCompactCurrency(totalCost)} icon={DollarSign} />
        <Metric label="Low Spares" value={lowSpareParts.toString()} icon={AlertTriangle} />
      </div>

      <div className="w-fit max-w-full rounded-xl bg-slate-100 p-1">
        <div className="flex flex-wrap gap-1">
          {[
            { key: "schedules", label: "Maintenance Schedules", icon: Calendar },
            { key: "breakdowns", label: "Breakdown Log", icon: AlertTriangle },
            { key: "spares", label: "Spares in Maintenance", icon: DollarSign },
          ].map((item) => (
            <button
              key={item.key}
              onClick={() => setTab(item.key as "schedules" | "breakdowns" | "spares")}
              className={`flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-bold transition ${
                tab === item.key ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700"
              }`}
            >
              <item.icon className="h-3.5 w-3.5" />
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {tab === "schedules" ? (
        <>
          <div className="flex flex-wrap gap-2">
            {["all", "scheduled", "overdue", "in_progress", "completed", "cancelled"].map((status) => (
              <button
                key={status}
                onClick={() => setFilterStatus(status)}
                className={`rounded-full px-3 py-1.5 text-xs font-bold capitalize transition ${
                  filterStatus === status ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {status === "all" ? "All" : status.replace(/_/g, " ")}
              </button>
            ))}
          </div>
          <Card>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/50 text-left text-slate-500">
                      <th className="px-5 py-3 font-medium">Machine</th>
                      <th className="px-5 py-3 font-medium">Type</th>
                      <th className="px-5 py-3 font-medium">Description</th>
                      <th className="px-5 py-3 font-medium">Frequency</th>
                      <th className="px-5 py-3 font-medium">Due Date</th>
                      <th className="px-5 py-3 font-medium">Assigned</th>
                      <th className="px-5 py-3 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredSchedules.map((row) => (
                      <tr key={row.id} className="hover:bg-slate-50">
                        <td className="px-5 py-3">
                          <p className="text-xs font-bold text-slate-900">{machineLabel(row.machine_id)}</p>
                          <p className="text-xs text-slate-500">{MACHINE_LABELS[row.machine_type] ?? row.machine_type}</p>
                        </td>
                        <td className="px-5 py-3 text-xs font-semibold capitalize">{row.maintenance_type.replace(/_/g, " ")}</td>
                        <td className="px-5 py-3 text-xs text-slate-700">{row.description || "-"}</td>
                        <td className="px-5 py-3 text-xs text-slate-600 capitalize">{row.frequency_type.replace(/_/g, " ")}</td>
                        <td className="px-5 py-3 text-xs font-mono font-bold text-slate-800">{row.next_due_date}</td>
                        <td className="px-5 py-3 text-xs text-slate-700">{row.assigned_to || "-"}</td>
                        <td className="px-5 py-3">
                          <span className={`rounded-full px-2 py-0.5 text-xs font-bold capitalize ${STATUS_STYLE[row.status] ?? "bg-slate-100 text-slate-700"}`}>{row.status.replace(/_/g, " ")}</span>
                        </td>
                      </tr>
                    ))}
                    {!filteredSchedules.length && !loading ? (
                      <tr>
                        <td colSpan={7} className="px-5 py-8 text-center text-sm text-slate-500">
                          No schedules match this filter.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        </>
      ) : null}

      {tab === "breakdowns" ? (
        <div className="space-y-4">
          {breakdowns.map((row) => (
            <Card key={row.id} className="cursor-pointer transition-shadow hover:shadow-md" onClick={() => setSelectedBreakdown(row)}>
              <CardContent className="p-5">
                <div className="mb-2 flex items-start justify-between">
                  <div>
                    <div className="mb-1 flex items-center gap-2">
                      <p className="text-sm font-black text-slate-900">{machineLabel(row.machine_id)}</p>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-bold capitalize ${STATUS_STYLE[row.status] ?? "bg-slate-100 text-slate-700"}`}>{row.status.replace(/_/g, " ")}</span>
                    </div>
                    <p className="text-xs text-slate-500">
                      {MACHINE_LABELS[row.machine_type] ?? row.machine_type} | {row.breakdown_date}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-lg font-black text-red-600">{row.downtime_minutes > 0 ? `${formatFixedDecimal((row.downtime_minutes / 60), 1)} hrs` : "Ongoing"}</p>
                    <p className="text-xs text-slate-500">{formatCurrency(row.cost)}</p>
                  </div>
                </div>
                <p className="text-xs text-slate-700">{pressReasonLabel(`breakdown_${row.failure_category}`)} · {row.issue_description}</p>
                {row.machine_ref_id ? <Link href={`/machines/${row.machine_ref_id}#asset-performance`} onClick={event => event.stopPropagation()} className="mt-2 inline-block text-sm font-semibold underline">Machine and linked jobs</Link> : null}
                {row.usage.length ? <p className="mt-1 text-xs font-bold text-orange">Spares deducted: {row.usage.map((usage) => `${usage.part_code} x ${usage.quantity_used}`).join(", ")}</p> : null}
              </CardContent>
            </Card>
          ))}
          {!breakdowns.length && !loading ? <div className="rounded-xl border border-dashed border-slate-200 px-4 py-8 text-center text-sm font-semibold text-slate-500">No breakdown logs yet.</div> : null}
        </div>
      ) : null}

      {tab === "spares" ? (<>
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/50 text-left text-slate-500">
                    <th className="px-5 py-3 font-medium">Part</th>
                    <th className="px-5 py-3 font-medium">Machine</th>
                    <th className="px-5 py-3 font-medium">Stock</th>
                    <th className="px-5 py-3 font-medium">Reorder</th>
                    <th className="px-5 py-3 font-medium">Avg Rate</th>
                    <th className="px-5 py-3 font-medium">Location</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {spareParts.map((part) => (
                    <tr key={part.id} className={part.current_stock <= part.reorder_level ? "bg-amber-50/50" : ""}>
                      <td className="px-5 py-3">
                        <p className="font-black text-slate-900">{part.part_code}</p>
                        <p className="text-xs font-semibold text-slate-500">{part.part_name}</p>
                        {part.is_critical ? <p className="text-xs font-semibold text-amber-900">Critical spare</p> : null}
                      </td>
                      <td className="px-5 py-3 text-xs text-slate-700">{part.machine_type ? MACHINE_LABELS[part.machine_type] ?? part.machine_type : "-"}</td>
                      <td className="px-5 py-3 text-xs text-slate-900">
                        <p className="font-black">{part.current_stock} {part.unit}</p>
                        <button type="button" onClick={() => setReviewPart(part)} className="mt-1 font-medium underline">Check ledger</button>
                      </td>
                      <td className="px-5 py-3 text-xs text-slate-600">
                        {part.reorder_level} {part.unit}
                        <button type="button" className="ml-2 min-h-11 font-semibold underline" onClick={() => setSpareEdit(spareEdit === part.id ? null : part.id)}>Edit minimum</button>
                        {spareEdit === part.id ? <form className="space-y-2" action={async data => runSave(async () => {
                          const result = await updateMaintenanceSpareMinimumAction({ part: part.id, minimum: String(data.get("minimum") ?? ""), critical: data.get("critical") === "on" });
                          if (!result.success) throw Error(result.error);
                          setSpareEdit(null); await loadData();
                        })}>
                          <label className="block font-semibold">Minimum stock<input name="minimum" className="form-input" type="number" min={0} step="any" required defaultValue={part.reorder_level} /></label>
                          <label className="flex min-h-11 items-center gap-2"><input name="critical" type="checkbox" defaultChecked={part.is_critical} /> Critical spare</label>
                          <Button>Save minimum</Button>
                        </form> : null}
                      </td>
                      <td className="px-5 py-3 text-xs font-semibold">{formatCurrency(part.average_rate)}</td>
                      <td className="px-5 py-3 text-xs text-slate-600">{part.location || "-"}</td>
                    </tr>
                  ))}
                  {!spareParts.length && !loading ? (
                    <tr>
                      <td colSpan={6} className="px-5 py-8 text-center text-sm text-slate-500">
                        No spare parts configured yet.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
        {reviewPart ? <MaintenanceSpareReview key={reviewPart.id} partId={reviewPart.id} name={reviewPart.part_name}
          canReview={canReverseSpareUsage} onSaved={loadData} /> : null}
      </>) : null}

      {selectedBreakdown ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" onClick={() => setSelectedBreakdown(null)}>
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-3xl bg-white shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between rounded-t-3xl bg-slate-900 p-5 text-white">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-slate-400">Breakdown Report</p>
                <p className="text-lg font-black">{machineLabel(selectedBreakdown.machine_id)}</p>
              </div>
              <button onClick={() => setSelectedBreakdown(null)} className="rounded-lg p-2 transition hover:bg-white/10">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-3 p-5 text-xs">
              {errorMessage ? <p role="alert" className="rounded-xl bg-red-50 p-3 text-red-800">{errorMessage}</p> : null}
              <Field label="Issue" value={selectedBreakdown.issue_description} />
              <Field label="Root Cause" value={selectedBreakdown.root_cause || "-"} />
              <Field label="Action Taken" value={selectedBreakdown.action_taken || "-"} />
              <Field label="Vendor" value={selectedBreakdown.vendor_name || "-"} />
              <Field label="Bill Number" value={selectedBreakdown.bill_number || "-"} />
              <Field
                label="Bill Proof"
                value={
                  selectedBreakdown.bill_storage_path
                    ? `${selectedBreakdown.bill_storage_bucket || "maintenance-bills"} / ${selectedBreakdown.bill_storage_path}`
                    : selectedBreakdown.cost > 0
                      ? "Missing bill proof"
                      : "No external charge"
                }
              />
              <Field label="Reported By" value={selectedBreakdown.reported_by || "-"} />
              <Field label="Resolved By" value={selectedBreakdown.resolved_by || "-"} />
              <Field label="Status" value={selectedBreakdown.status.replace(/_/g, " ")} />
              {selectedBreakdown.status !== "resolved" ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-semibold text-amber-900">
                  The machine stays locked out (breakdown) until this is resolved and a manager signs it back into service on the machine page.
                  <div className="mt-2"><Button type="button" disabled={saving} onClick={() => resolveBreakdown(selectedBreakdown)}>Mark resolved</Button></div>
                </div>
              ) : null}
              {/* FS-87: photos of the failure and a spoken description, kept with the breakdown. */}
              <RecordMedia parentKind="breakdown" parentId={selectedBreakdown.id} canAdd={selectedBreakdown.status !== "resolved"} />
              {selectedBreakdown.usage.length ? (
                <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                  <p className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">Spare Usage</p>
                  {selectedBreakdown.usage.map((usage) => (
                    <div key={usage.id} className="space-y-2 text-xs text-slate-700">
                      <p>{usage.part_code} - {usage.part_name}: {usage.quantity_used} {usage.unit} ({formatCurrency(usage.amount)})</p>
                      {canReverseSpareUsage && reverseUsageId !== usage.id ? (
                        <Button type="button" variant="secondary" disabled={saving} onClick={() => { setReverseUsageId(usage.id); setReverseReason(""); }}>Correct spare issue</Button>
                      ) : null}
                      {canReverseSpareUsage && reverseUsageId === usage.id ? (
                        <div className="space-y-2 rounded-lg border border-slate-200 p-3">
                          <p>This will restore {usage.quantity_used} {usage.unit} to {usage.part_name} and record a stock reversal.</p>
                          <label className="block">Correction reason
                            <textarea value={reverseReason} maxLength={2000} onChange={(event) => setReverseReason(event.target.value)} className="mt-1 block w-full rounded-md border border-slate-300 p-2" />
                          </label>
                          <div className="flex gap-2">
                            <Button type="button" disabled={saving || reverseReason.trim().length < 10} onClick={() => returnSpareUsage(usage.id)}>Return to stock</Button>
                            <Button type="button" variant="secondary" disabled={saving} onClick={() => setReverseUsageId(null)}>Cancel</Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {showForm ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" onClick={() => !saving && setShowForm(false)}>
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-3xl bg-white shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between rounded-t-3xl bg-slate-900 p-5 text-white">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-slate-400">{formMode === "schedule" ? "New Schedule" : "Breakdown Log"}</p>
                <p className="text-lg font-black">{formMode === "schedule" ? "Add Maintenance Task" : "Log Breakdown with Bill + Spares"}</p>
              </div>
              <button type="button" disabled={saving} onClick={() => setShowForm(false)} className="rounded-lg p-2 transition hover:bg-white/10" aria-label="Close maintenance form">
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleSave} className="space-y-4 p-5">
              {errorMessage ? <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{errorMessage}</p> : null}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="maintenance-machine" className="mb-1 block text-xs font-bold text-slate-700">Machine</label>
                  <select id="maintenance-machine" value={fMachine} onChange={(event) => { setFMachine(event.target.value); setFMachineType(maintenanceMachineType(machines.find((row) => row.id === event.target.value)?.machine_type)); }} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" required>
                    <option value="">Select machine</option>
                    {machines.map((machine) => <option key={machine.id} value={machine.id}>{machine.machine_name ?? machine.machine_code}{machine.status && machine.status !== "active" ? ` (${machine.status})` : ""}</option>)}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-slate-700">Machine Type</label>
                  <select value={fMachineType} onChange={(event) => setFMachineType(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                    {Object.entries(MACHINE_LABELS).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                {formMode === "schedule" ? (
                  <>
                    <div>
                      <label className="mb-1 block text-xs font-bold text-slate-700">Maintenance Type</label>
                      <select value={fMaintenanceType} onChange={(event) => setFMaintenanceType(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                        <option value="preventive">Preventive</option>
                        <option value="corrective">Corrective</option>
                        <option value="inspection">Inspection</option>
                        <option value="calibration">Calibration</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-bold text-slate-700">Frequency</label>
                      <select value={fFrequency} onChange={(event) => setFFrequency(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                        <option value="daily">Daily</option>
                        <option value="weekly">Weekly</option>
                        <option value="monthly">Monthly</option>
                        <option value="quarterly">Quarterly</option>
                        <option value="half_yearly">Half Yearly</option>
                        <option value="yearly">Yearly</option>
                      </select>
                    </div>
                  </>
                ) : null}
                <div className="col-span-2">
                  <label htmlFor="maintenance-description" className="mb-1 block text-xs font-bold text-slate-700">{formMode === "schedule" ? "Description" : "Issue Description"}</label>
                  <input
                    id="maintenance-description"
                    value={formMode === "schedule" ? fDescription : bIssue}
                    onChange={(event) => (formMode === "schedule" ? setFDescription(event.target.value) : setBIssue(event.target.value))}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    required
                  />
                </div>
                {formMode === "breakdown" ? (
                  <>
                    <div className="col-span-2">
                      <label className="mb-1 block text-xs font-bold text-slate-700">Failure category
                        <select className="form-input" value={failureCategory} onChange={event => setFailureCategory(event.target.value)}>
                          <option value="unspecified">Unspecified</option><option value="mechanical">Mechanical</option><option value="electrical">Electrical</option><option value="hydraulic">Hydraulic</option>
                        </select>
                      </label>
                      <label className="mb-1 block text-xs font-bold text-slate-700">Root Cause</label>
                      <input value={bRootCause} onChange={(event) => setBRootCause(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
                    </div>
                    <div className="col-span-2">
                      <label className="mb-1 block text-xs font-bold text-slate-700">Action Taken</label>
                      <input value={bActionTaken} onChange={(event) => setBActionTaken(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
                    </div>
                  </>
                ) : null}
                {formMode === "schedule" ? (
                  <div className="min-w-0">
                    <label htmlFor="maintenance-due" className="mb-1 block text-xs font-bold text-slate-700">Due Date</label>
                    <input id="maintenance-due" type="date" value={fDueDate} onChange={(event) => setFDueDate(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" required />
                  </div>
                ) : null}
                {formMode === "schedule" ? (
                  <label className="block text-xs font-bold text-slate-700">Assigned To
                    <input value={fAssignedTo} onChange={(event) => setFAssignedTo(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
                  </label>
                ) : null}
                {formMode === "breakdown" ? (
                  <>
                    <div>
                      <label htmlFor="maintenance-charge" className="mb-1 block text-xs font-bold text-slate-700">External Charges</label>
                      <input id="maintenance-charge" type="text" inputMode="decimal" value={bCost} onChange={(event) => setBCost(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-bold text-slate-700">Vendor</label>
                      <input value={bVendor} onChange={(event) => setBVendor(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
                    </div>
                    <div>
                      <label htmlFor="maintenance-bill-number" className="mb-1 block text-xs font-bold text-slate-700">Bill Number</label>
                      <input id="maintenance-bill-number" value={bBillNumber} onChange={(event) => setBBillNumber(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
                    </div>
                    <div className="min-w-0">
                      <label className="mb-1 block text-xs font-bold text-slate-700">Bill File</label>
                      <input type="file" onChange={(event) => setBBillFile(event.target.files?.[0] ?? null)} className="w-full rounded-lg border border-slate-200 bg-white p-2 text-xs" accept=".pdf,.png,.jpg,.jpeg,.webp" />
                    </div>
                    <div>
                      <label htmlFor="maintenance-spare" className="mb-1 block text-xs font-bold text-slate-700">Spare Part Used</label>
                      <select id="maintenance-spare" value={bSparePartId} onChange={(event) => setBSparePartId(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm">
                        <option value="">No spare part</option>
                        {spareParts.map((part) => (
                          <option key={part.id} value={part.id}>
                            {part.part_code} - {part.part_name} ({part.current_stock} {part.unit})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="maintenance-spare-quantity" className="mb-1 block text-xs font-bold text-slate-700">Quantity Used</label>
                      <input id="maintenance-spare-quantity" type="text" inputMode="decimal" value={bSpareQty} onChange={(event) => setBSpareQty(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
                      {selectedPart && expectedSpareAmount !== null && expectedSpareAmount > 0 ? <p className="mt-1 text-xs text-slate-600">Spare value at current rate {formatCurrency(expectedSpareAmount)}</p> : null}
                    </div>
                  </>
                ) : null}
              </div>
              <div className="flex justify-end gap-3">
                <Button type="button" variant="secondary" disabled={saving} onClick={() => setShowForm(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={saving} className="bg-slate-900 text-white hover:bg-slate-800">
                  {saving ? "Saving..." : formMode === "schedule" ? "Add Schedule" : "Log Breakdown"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Metric({ label, value, icon: Icon }: { label: string; value: string; icon: typeof AlertTriangle }) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="mb-1 flex items-center gap-2">
          <Icon className="h-4 w-4 text-slate-700" />
          <p className="text-xs font-bold uppercase tracking-wider text-slate-500">{label}</p>
        </div>
        <p className="text-xl font-black text-slate-900">{value}</p>
      </CardContent>
    </Card>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="mb-0.5 text-xs font-bold uppercase tracking-wider text-slate-500">{label}</p>
      <p className="text-xs text-slate-800">{value}</p>
    </div>
  );
}
