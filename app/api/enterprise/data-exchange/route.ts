import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { branchSchema, dataExchangeJobSchema, profileSchema } from "@/lib/validations/schemas";
import { getErrorMessage } from "@/lib/utils/errors";
import { masterPickerTag } from "@/lib/data/master-pickers";
import { recordsToCsv } from "@/lib/utils/csv";

type ModuleConfig = {
  table: string;
  label: string;
  columns: string[];
  requiredForImport: string[];
};

const moduleConfigs: Record<string, ModuleConfig> = {
  customers: {
    table: "customers",
    label: "customers",
    columns: ["customer_name", "company_name", "customer_type", "phone", "whatsapp_number", "email", "gst_number", "city", "state", "pincode", "contact_person", "payment_terms", "notes", "is_active"],
    requiredForImport: ["customer_name"]
  },
  aluminium_profiles: {
    table: "aluminium_profiles",
    label: "profiles",
    columns: ["profile_code", "profile_name", "application_category", "section_weight_kg_per_m", "alloy", "temper", "standard_length_m", "notes", "is_active"],
    requiredForImport: ["profile_code", "profile_name", "section_weight_kg_per_m"]
  },
  vendors: {
    table: "vendors",
    label: "vendors",
    columns: ["vendor_name", "vendor_type", "contact_person", "phone", "email", "gst_number", "city", "state", "payment_terms", "notes", "is_active"],
    requiredForImport: ["vendor_name", "vendor_type"]
  },
  inventory_items: {
    table: "inventory_items",
    label: "inventory_items",
    columns: ["item_code", "item_name", "item_category", "unit", "current_stock", "reorder_level", "average_rate", "location", "is_active"],
    requiredForImport: ["item_code", "item_name", "item_category", "unit"]
  },
  branches: {
    table: "branches",
    label: "branches",
    columns: ["branch_name", "branch_type", "address", "city", "state", "pincode", "phone", "manager_name", "is_active"],
    requiredForImport: ["branch_name", "branch_type"]
  }
};

const EXPORT_PAGE_SIZE = 1000;
const MAX_EXPORT_ROWS = 25_000;

class ExportLimitError extends Error {}

export async function POST(request: Request) {
  try {
    const context = await getSessionContext();
    if (!can(context.role, "create", "data_exchange")) {
      return NextResponse.json({ error: "You do not have permission to run data exchange jobs." }, { status: 403 });
    }

    const supabase = await createClient();
    const body = await request.json();
    const parsed = dataExchangeJobSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid data exchange request" }, { status: 400 });

    if (!Object.hasOwn(moduleConfigs, parsed.data.module_name)) {
      return NextResponse.json({ error: "Unsupported data exchange module" }, { status: 400 });
    }
    const config = moduleConfigs[parsed.data.module_name];
    const catalogKind = parsed.data.job_type !== "import" ? null
      : config.table === "aluminium_profiles" ? "profile"
      : config.table === "branches" ? "branch" : null;
    const stableId = z.string().guid().optional().safeParse(catalogKind ? body.requestId : undefined);
    if (!stableId.success) return NextResponse.json({ error: "Invalid import request ID." }, { status: 400 });

    const jobResult = await supabase.from("data_exchange_jobs").insert({
      ...(stableId.data ? { id: stableId.data } : {}),
      company_id: context.companyId,
      job_type: parsed.data.job_type,
      module_name: parsed.data.module_name,
      status: "running",
      started_by: context.userId,
      started_at: new Date().toISOString()
    }).select("id, company_id, job_type, module_name, status, result_json, error_message, started_by, started_at, completed_at, created_at").single();
    let job = jobResult.data;
    if (stableId.data && jobResult.error?.code === "23505") {
      const existing = await supabase.from("data_exchange_jobs").select("id, company_id, job_type, module_name, status, result_json, error_message, started_by, started_at, completed_at, created_at").eq("id", stableId.data)
        .eq("company_id", context.companyId).eq("started_by", context.userId)
        .eq("module_name", parsed.data.module_name).eq("job_type", "import").maybeSingle();
      job = existing.data;
      if (!job) return NextResponse.json({ error: "This import request ID is unavailable." }, { status: 409 });
      if (job.status === "failed" || job.status === "cancelled") {
        return NextResponse.json({ error: job.error_message ?? "This import job has ended.", job }, { status: 409 });
      }
    }
    if (!job) return NextResponse.json({ error: getErrorMessage(jobResult.error, "Could not create data exchange job") }, { status: 500 });
    const jobId = job.id;

    if (parsed.data.job_type === "export") {
      try {
        const rows = await fetchExportRows(supabase, config, context.companyId);
        const csv = recordsToCsv(config.columns, rows);
        const completedJob = await completeJob(supabase, jobId, context.companyId, { rows: rows.length });
        return NextResponse.json({ csv, filename: `${config.label}.csv`, job: completedJob, message: `Exported ${rows.length} records` });
      } catch (error) {
        const message = getErrorMessage(error, "Could not export records");
        const failedJob = await failJob(supabase, jobId, context.companyId, message);
        return NextResponse.json({ error: message, job: failedJob }, { status: error instanceof ExportLimitError ? 413 : 500 });
      }
    }

    const csvText = String(body.csv ?? "").trim();
    if (!csvText) {
      const failedJob = await failJob(supabase, jobId, context.companyId, "Paste CSV text before importing");
      return NextResponse.json({ error: "Paste CSV text before importing", job: failedJob }, { status: 400 });
    }
    const rows = parseCsv(csvText);
    const missingColumns = config.requiredForImport.filter((column) => !rows.headers.includes(column));
    if (missingColumns.length) {
      const message = `Missing required columns: ${missingColumns.join(", ")}`;
      const failedJob = await failJob(supabase, jobId, context.companyId, message);
      return NextResponse.json({ error: message, job: failedJob }, { status: 400 });
    }

    const payload = rows.records.map((record) => sanitizeImportRecord(config, record));
    if (catalogKind) {
      return await importCatalog(supabase, context.companyId, jobId, catalogKind, payload);
    }
    const insertResult = await supabase.from(config.table as any)
      .insert(payload.map((record) => ({ ...record, company_id: context.companyId }))).select("id");
    if (insertResult.error) throw insertResult.error;
    if (config.table === "customers") revalidateTag(masterPickerTag(context.companyId, "customers"), { expire: 0 });
    const completedJob = await completeJob(supabase, jobId, context.companyId, { rows: insertResult.data?.length ?? 0 });
    return NextResponse.json({ job: completedJob, message: `Imported ${insertResult.data?.length ?? 0} records` });
  } catch (error) {
    return NextResponse.json({ error: getErrorMessage(error, "Data exchange failed") }, { status: 500 });
  }
}

async function importCatalog(
  supabase: Awaited<ReturnType<typeof createClient>>,
  companyId: string,
  jobId: string,
  kind: "profile" | "branch",
  payload: Record<string, unknown>[],
) {
  async function rejectImport(message: string, status: number, uncertain = false) {
    const job = await failJob(supabase, jobId, companyId, message);
    if (uncertain && job?.status === "completed" && typeof job.result_json?.rows === "number") {
      if (kind === "profile") revalidateTag(masterPickerTag(companyId, "profiles"), { expire: 0 });
      return NextResponse.json({ job, message: `Imported ${job.result_json.rows} records` });
    }
    return NextResponse.json({ error: message, job }, { status });
  }

  if (!payload.length) return rejectImport("Enter at least one record before importing.", 400);
  const records = [];
  for (const [index, record] of payload.entries()) {
    const parsed = kind === "profile"
      ? profileSchema.safeParse({ application_category: "other", ...record })
      : branchSchema.safeParse(record);
    if (!parsed.success) return rejectImport(`Record ${index + 1}: ${parsed.error.issues[0]?.message ?? "Check the record"}`, 400);
    records.push(parsed.data);
  }

  try {
    const result = await supabase.rpc("create_catalog_records", {
      p_kind: kind, p_request: jobId, p_import_job: jobId, p_rows: records,
    });
    if (result.error) {
      const status = result.error.code === "23505" ? 409 : ["22023", "23514"].includes(result.error.code) ? 400 : 500;
      const uncertain = !/^[A-Z0-9]{5}$/.test(result.error.code ?? "");
      return await rejectImport(getErrorMessage(result.error, "Could not import catalog records."), status, uncertain);
    }
  } catch (error) {
    return rejectImport(getErrorMessage(error, "Could not confirm the catalog import."), 500, true);
  }
  const job = await readJob(supabase, jobId, companyId);
  if (kind === "profile") revalidateTag(masterPickerTag(companyId, "profiles"), { expire: 0 });
  return NextResponse.json({ job, message: `Imported ${records.length} records` });
}

async function fetchExportRows(
  supabase: Awaited<ReturnType<typeof createClient>>,
  config: ModuleConfig,
  companyId: string
): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  while (rows.length < MAX_EXPORT_ROWS) {
    const pageSize = Math.min(EXPORT_PAGE_SIZE, MAX_EXPORT_ROWS - rows.length);
    const result = await supabase
      .from(config.table as any)
      .select(config.columns.join(","))
      .eq("company_id", companyId)
      .order("created_at", { ascending: false })
      .range(rows.length, rows.length + pageSize - 1);
    if (result.error) throw result.error;
    const page = (result.data ?? []) as unknown as Record<string, unknown>[];
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }

  const overflow = await supabase
    .from(config.table as any)
    .select("id")
    .eq("company_id", companyId)
    .range(MAX_EXPORT_ROWS, MAX_EXPORT_ROWS);
  if (overflow.error) throw overflow.error;
  if (overflow.data?.length) {
    throw new ExportLimitError(`Export exceeds ${MAX_EXPORT_ROWS.toLocaleString()} rows. Narrow the module data or use a managed database export.`);
  }
  return rows;
}

async function completeJob(supabase: Awaited<ReturnType<typeof createClient>>, jobId: string, companyId: string, result: Record<string, unknown>) {
  const { data } = await supabase.from("data_exchange_jobs").update({
    status: "completed",
    result_json: result,
    completed_at: new Date().toISOString()
  }).eq("id", jobId).eq("company_id", companyId).select("id, company_id, job_type, module_name, status, result_json, error_message, started_by, started_at, completed_at, created_at").single();
  return data;
}

async function failJob(supabase: Awaited<ReturnType<typeof createClient>>, jobId: string, companyId: string, errorMessage: string) {
  const { data } = await supabase.from("data_exchange_jobs").update({
    status: "failed",
    error_message: errorMessage,
    completed_at: new Date().toISOString()
  }).eq("id", jobId).eq("company_id", companyId).eq("status", "running").select("id, company_id, job_type, module_name, status, result_json, error_message, started_by, started_at, completed_at, created_at").maybeSingle();
  return data ?? await readJob(supabase, jobId, companyId);
}

async function readJob(supabase: Awaited<ReturnType<typeof createClient>>, jobId: string, companyId: string) {
  const { data } = await supabase.from("data_exchange_jobs").select("id, company_id, job_type, module_name, status, result_json, error_message, started_by, started_at, completed_at, created_at").eq("id", jobId).eq("company_id", companyId).maybeSingle();
  return data;
}

function parseCsv(csv: string) {
  const lines = csv.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const headers = splitCsvLine(lines[0] ?? "").map((header) => header.trim());
  const records = lines.slice(1).map((line) => {
    const values = splitCsvLine(line);
    return headers.reduce<Record<string, string>>((record, header, index) => {
      record[header] = values[index]?.trim() ?? "";
      return record;
    }, {});
  });
  return { headers, records };
}

function splitCsvLine(line: string) {
  const values: string[] = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = line[index + 1];
    if (char === '"' && quoted && next === '"') {
      current += '"';
      index += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      values.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  values.push(current);
  return values;
}

function sanitizeImportRecord(config: ModuleConfig, record: Record<string, string>) {
  const output: Record<string, unknown> = {};
  for (const column of config.columns) {
    const value = record[column];
    if (value === undefined || value === "") continue;
    if (["is_active"].includes(column)) output[column] = ["true", "1", "yes", "active"].includes(value.toLowerCase());
    else if (["section_weight_kg_per_m", "standard_length_m", "current_stock", "reorder_level", "average_rate"].includes(column)) output[column] = Number(value);
    else output[column] = stripHtmlTags(value);
  }
  return output;
}

function stripHtmlTags(value: string): string {
  return value.replace(/<[^>]*>/g, "").trim();
}
