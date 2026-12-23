// Turns the catalogue text into document specifications.
//   # CODE | title | Hindi title | class | anchor | area=.. trig=.. size=.. safety conf roles=a,b
//   [Title]            fields on the next lines, separated by |      Label* : type unit =binding
//   [@anchor]          the standard heading of that source record
//   {Title} ...        table: list=.. or data=dataset:dimension, cols=a,b, blank=rows; the next line adds columns to fill
//   {#Title}           checklist; the next line lists items separated by ;
//   > a; b             signatures     ~ text   printed note
import { CLASS_ROUTE, DEPARTMENT_BY_CODE, OPEN_HR_CODES } from "./departments.ts";
import { columnLabel, typeOfColumn } from "./labels.ts";
import { DOC_CLASSES, FIELD_TYPES, type DocBlock, type DocClass, type DocField, type DocType, type FieldType, type TableBlock } from "./types.ts";

/** Column types of every source, measured from the migrated schema by scripts/build-document-catalogue.mjs. */
export type SourceColumns = {
  anchors: Record<string, Record<string, { table: string; cols: Record<string, string> }>>;
  lists: Record<string, Record<string, Record<string, string>>>; calcs: Record<string, Record<string, string>>; datasets: Record<string, Record<string, string>>;
};

const HEADINGS: Record<string, string> = {
  period: "From* : date =period.from | To* : date =period.to | Machine =period.machine",
  shift: "Date* : date =period.from | Shift* =period.shift | Machine =period.machine",
  order: "Order* =order.order_number | Customer* =customer.customer_name | Order date =order.order_date | Dispatch by =order.expected_dispatch_date | Priority =order.priority | Stage =order.current_stage",
  job: "Job* =job.job_number | Order =order.order_number | Customer =customer.customer_name | Press =machine.machine_name | Profile* =profile.profile_code | Profile name =profile.profile_name | Die =die.die_number | Alloy =profile.alloy | Temper =profile.temper | Planned date =job.planned_date | Shift =job.shift | Planned: num kg =job.planned_quantity_kg | Status =job.status",
  heat: "Heat batch* =heat.batch_number | Heat number =heat.heat_number | Furnace =heat.furnace_name | Date* =heat.production_date | Alloy* =heat.alloy | Temper =heat.temper | Billet diameter: num in =heat.billet_diameter_inch | Billet length: num mm =heat.billet_length_mm | Status =heat.status",
  scrap_receipt: "Receipt* =scrap_receipt.receipt_number | Supplier =vendor.vendor_name | Vehicle* =scrap_receipt.vehicle_number | Challan =scrap_receipt.challan_number | Scrap type =scrap_type.name | Alloy =scrap_receipt.alloy | Net weight* : num kg =scrap_receipt.net_kg | Weighbridge slip =scrap_receipt.weighbridge_reference | Started =scrap_receipt.started_at | Received by =@scrap_receipt.started_by",
  billet_lot: "Lot* =billet_lot.batch_number | Supplier =vendor.vendor_name | Supplier heat =billet_lot.supplier_heat_number | Received =billet_lot.received_date | Alloy =billet_lot.alloy | Temper =billet_lot.temper | Billets =billet_lot.billet_count | Weight: num kg =billet_lot.weight_kg",
  die: "Die* =die.die_number | Profile =profile.profile_code | Customer =customer.customer_name | Owner =die.ownership_type | Status =die.die_status | Cavities =die.number_of_cavities | Location =die.rack_location",
  die_prep: "Die* =die.die_number | Profile =profile.profile_code | Job =job.job_number | Press =machine.machine_name | Planned date =job.planned_date | Shift =job.shift | Status =die_prep.status | Location =die.rack_location",
  die_trial: "Die* =die.die_number | Profile =profile.profile_code | Customer =customer.customer_name | Trial date* =die_trial.trial_date | Tried by =@die_trial.trial_by",
  ageing: "Batch* =ageing.batch_number | Oven =machine.machine_name | Recipe* =recipe.recipe_code | Temper =recipe.target_temper | Status =ageing.status | Started =ageing.started_at | Ended =ageing.ended_at | Loaded by =@ageing.loaded_by",
  inspection: "Inspection* =inspection.batch_number | Job =job.job_number | Order =order.order_number | Customer =customer.customer_name | Profile* =profile.profile_code | Die =die.die_number | Press =machine.machine_name | Date* =inspection.inspection_date | Checked: num kg =inspection.quantity_checked_kg | Inspector =inspection.inspector_name | Result =inspection.status",
  ncr: "NCR* =ncr.ncr_number | Title* =ncr.title | Job =job.job_number | Order =order.order_number | Customer =customer.customer_name | Profile =profile.profile_code | Raised on =ncr.created_at | Status =ncr.status",
  complaint: "Complaint* =complaint.complaint_number | Customer* =customer.customer_name | Order =order.order_number | Dispatch =dispatch.dispatch_number | Category =complaint.category | Severity =complaint.severity | Reported on =complaint.reported_on | Status =complaint.status",
  rework: "NCR* =ncr.ncr_number | Job =job.job_number | Profile =profile.profile_code | Customer =customer.customer_name | Ordered on =rework.ordered_at",
  lab: "Request* =lab.request_number | Sample* =lab.sample_ref | Material =lab.material_kind | Job =job.job_number | Profile =profile.profile_code | Heat =heat.batch_number | Laboratory =vendor.vendor_name | Status =lab.status",
  packing: "Packing job* =packing.packaging_number | Order =order.order_number | Customer =customer.customer_name | Profile =profile.profile_code | Date =packing.scheduled_date | Pieces =packing.pieces | Weight: num kg =packing.profile_weight_kg | Status =packing.status",
  bundle: "Bundle* =bundle.bundle_number | Order =order.order_number | Customer =customer.customer_name | Profile =profile.profile_code | Pieces =bundle.number_of_pieces | Gross: num kg =bundle.gross_weight_kg | Tare: num kg =bundle.tare_weight_kg",
  dispatch: "Dispatch* =dispatch.dispatch_number | Order =order.order_number | Customer* =customer.customer_name | Date =dispatch.dispatch_date | Vehicle* =dispatch.vehicle_number | Transporter =dispatch.transporter_name | LR number =dispatch.lr_number | E-way bill =dispatch.eway_bill_number | Status =dispatch.delivery_status",
  finishing: "Order* =order.order_number | Customer =customer.customer_name | Profile =profile.profile_code | Operation* =finishing.finishing_type | Vendor =vendor.vendor_name | Planned date =finishing.planned_date | Weight in: num kg =finishing.input_weight_kg | Status =finishing.status",
  machine: "Machine* =machine.machine_name | Code =machine.machine_code | Type =machine.machine_type | Location =machine.location | Status =machine.status",
  breakdown: "Machine* =machine.machine_name | Date* =breakdown.breakdown_date | Started =breakdown.start_time | Problem* =breakdown.issue_description | Reported by =breakdown.reported_by | Status =breakdown.status | Downtime: num min =breakdown.downtime_minutes",
  work_order: "Work order* =work_order.work_order_number | Work* =work_order.title | Machine =machine.machine_name | Die =die.die_number | Priority =work_order.priority | Status =work_order.status | Technician =@work_order.technician_id | Due =work_order.due_on",
  pm: "Task* =pm_plan.task | Machine =machine.machine_name | Asset =pm_plan.asset_label | Due from =pm.window_start | Due to =pm.window_end | Status =pm.status | Done at =pm.done_at | Done by =@pm.completed_by",
  po: "Purchase order* =po.po_number | Supplier* =vendor.vendor_name | Date =po.order_date | Status =po.status",
  grn: "Receipt* =grn.reference | Date* =grn.receipt_date | Purchase order =po.po_number | Supplier* =vendor.vendor_name | Received by =@grn.created_by",
  bill: "Bill* =bill.invoice_number | Supplier* =vendor.vendor_name | Bill date =bill.invoice_date | Due =bill.due_date | Purchase order =po.po_number | Total: money INR =bill.total_amount | Status =bill.status",
  vendor: "Supplier* =vendor.vendor_name | Kind =vendor.vendor_type | Contact =vendor.contact_person | City =vendor.city | Payment terms =vendor.payment_terms",
  customer: "Customer* =customer.customer_name | Kind =customer.customer_type | City =customer.city | State =customer.state",
  lead: "Enquiry* =lead.lead_name | Company =lead.company_name | Contact =lead.contact_person | City =lead.city | Source =lead.lead_source | Status =lead.status | Owner =@lead.assigned_to",
  quote: "Quotation* =quote.quote_number | Customer* =customer.customer_name | Date =quote.quote_date | Valid until =quote.valid_until | Revision =quote.revision_number | Status =quote.status",
  invoice: "Invoice* =invoice.invoice_number | Customer* =customer.customer_name | Order =order.order_number | Date =invoice.invoice_date | Total: money INR =invoice.grand_total | Status =invoice.status",
  expense: "Expense* =expense.expense_number | Paid to =vendor.vendor_name | Description =expense.description | Department =expense.department | Bill number =expense.invoice_number | Bill date =expense.invoice_date | Total: money INR =expense.total_amount | Balance: money INR =expense.balance_amount",
  item: "Item* =item.item_name | Code* =item.item_code | Category =item.item_category | Stock: num =item.current_stock | Unit =item.unit | Location =item.location",
  employee: "Name* =employee.full_name | Department =employee.department | Role =employee.role",
  permit: "Permit* =permit.permit_number | Type* =permit.permit_type | Area* =permit.area | Machine =machine.machine_name | Work* =permit.work_description | Valid from* =permit.valid_from | Valid until* =permit.valid_until | Status =permit.status | Requested by =@permit.requested_by | Issued by =@permit.issued_by | Isolation points =permit.isolation_points | Gas test =permit.gas_test",
  incident: "Incident* =incident.incident_number | Kind* =incident.kind | Severity =incident.severity | When* =incident.occurred_at | Area* =incident.area | Machine =machine.machine_name | What happened* =incident.description | Immediate action =incident.immediate_action | Status =incident.status"
};
export const PERIOD_FIELDS = ["from", "to", "machine", "shift"];

export const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) || "x";
class CatalogueError extends Error {}

export function parseCatalogue(text: string, sources: SourceColumns): DocType[] {
  return text.split(/^# /m).slice(1).map(chunk => parseDocument(chunk, sources));
}

function parseDocument(chunk: string, sources: SourceColumns): DocType {
  const lines = chunk.split("\n").map(l => l.trim()).filter(Boolean);
  const [code, title, titleHi, cls, anchor, rest = ""] = lines[0].split("|").map(p => p.trim());
  const fail = (why: string): never => { throw new CatalogueError(`${code}: ${why}`); };
  if (!(DOC_CLASSES as readonly string[]).includes(cls)) fail(`unknown class ${cls}`);
  if (!["none", "period", "shift"].includes(anchor) && !sources.anchors[anchor]) fail(`unknown anchor ${anchor}`);
  const department = code.split("-")[0];
  if (!DEPARTMENT_BY_CODE.has(department)) fail("unknown department");
  const opt = Object.fromEntries(rest.split(/\s+/).filter(Boolean).map(p => { const i = p.indexOf("="); return i < 0 ? [p, "1"] : [p.slice(0, i), p.slice(i + 1)]; }));
  const money = ["FIN", "CST"].includes(department);
  const blocks: DocBlock[] = [], signers: string[] = [], keys = new Set<string>();
  const key = (label: string) => { let k = slug(label); for (let i = 2; keys.has(k); i++) k = `${slug(label)}_${i}`; keys.add(k); return k; };

  const field = (raw: string, used: Set<string>): DocField => {
    let s = raw.trim(), src: string | undefined, user = false;
    const eq = s.search(/=@?[a-z_]+\.[a-z_]+$/);
    if (eq >= 0) { src = s.slice(eq + 1); s = s.slice(0, eq).trim(); if (src.startsWith("@")) { user = true; src = src.slice(1); } }
    let type: FieldType = "text", unit: string | undefined, opts: string[] | undefined, typed = false;
    const colon = s.indexOf(":");
    let label = s;
    if (colon >= 0) {
      label = s.slice(0, colon).trim(); const spec = s.slice(colon + 1).trim(); typed = true;
      const pick = /^pick\((.+)\)$/.exec(spec);
      if (pick) { type = "pick"; opts = pick[1].split("/").map(o => o.trim()); }
      else { const [t, ...u] = spec.split(/\s+/); if (!(FIELD_TYPES as readonly string[]).includes(t)) fail(`bad type "${spec}" for ${label}`); type = t as FieldType; unit = u.join(" ") || undefined; }
    }
    const req = label.endsWith("*"); label = label.replace(/\*$/, "").trim();
    if (!label) fail(`empty label in "${raw}"`);
    if (src) {
      const [root, col] = src.split(".");
      let pg: string | undefined;
      if (root === "period") { if (!PERIOD_FIELDS.includes(col)) fail(`unknown binding ${src}`); pg = ["from", "to"].includes(col) ? "date" : "text"; }
      else if (root === "calc") pg = sources.calcs[anchor]?.[col];
      else pg = sources.anchors[anchor]?.[root]?.cols[col];
      if (!pg) fail(`unknown binding ${src}`);
      if (!typed && !user) type = typeOfColumn(col, pg!);
    }
    let k = slug(label); for (let i = 2; used.has(k); i++) k = `${slug(label)}_${i}`; used.add(k);
    return { k, label, type, ...(req ? { req } : {}), ...(unit ? { unit } : {}), ...(opts ? { opts } : {}), ...(src ? { src } : {}), ...(user ? { user } : {}) };
  };
  const fieldRow = (line: string, used: Set<string>) => line.split("|").filter(p => p.trim()).map(p => field(p, used));

  let used = new Set<string>();
  for (const line of lines.slice(1)) {
    const last = blocks[blocks.length - 1];
    if (line.startsWith("[@")) {
      const name = line.slice(2, -1); if (!HEADINGS[name]) fail(`no heading for ${name}`);
      if (name !== anchor) fail(`heading ${name} on a ${anchor} document`);
      used = new Set(); blocks.push({ t: "fields", k: key("reference"), title: "Reference", fields: fieldRow(HEADINGS[name], used) });
    } else if (line.startsWith("[")) { used = new Set(); const t = line.slice(1, -1); blocks.push({ t: "fields", k: key(t), title: t, fields: [] }); }
    else if (line.startsWith("{#")) { const t = line.slice(2, -1); blocks.push({ t: "check", k: key(t), title: t, items: [] }); }
    else if (line.startsWith("{")) {
      const m = /^\{(.+?)\}\s*(.*)$/.exec(line) ?? fail(`bad table ${line}`); const t = m[1];
      const o = Object.fromEntries(m[2].split(/\s+/).filter(Boolean).map((p: string) => p.split("="))) as Record<string, string>;
      const table: TableBlock = { t: "table", k: key(t), title: t, cols: [], extra: [], blank: Number(o.blank ?? 0) };
      let columns: Record<string, string> | undefined;
      if (o.list) { table.list = o.list; columns = sources.lists[anchor]?.[o.list]; }
      if (o.data) { const [d, dim] = o.data.split(":"); table.data = d; if (dim) table.dim = dim; columns = sources.datasets[d]; }
      if (o.list || o.data) {
        if (!columns) fail(`unknown source ${o.list ?? o.data}`);
        const names = o.cols === "*" ? Object.keys(columns!).filter(c => c !== "_id") : (o.cols ?? "").split(",");
        table.cols = names.map(c => columns![c] ? { c, label: columnLabel(c), type: typeOfColumn(c, columns![c]) } : fail(`unknown column ${c} in ${t}`));
        if (!["FIN", "CST", "SAL", "PUR"].includes(department) && opt.conf !== "1") table.cols = table.cols.filter(c => c.type !== "money");
      }
      used = new Set(); blocks.push(table);
    } else if (line.startsWith(">")) signers.push(...line.slice(1).split(";").map(s => s.trim()).filter(Boolean));
    else if (line.startsWith("~")) blocks.push({ t: "note", k: key("note"), text: line.slice(1).trim() });
    else if (!last) fail(`line before any block: ${line}`);
    else if (last.t === "check") last.items.push(...line.split(";").map(s => s.trim()).filter(Boolean).map(label => ({ k: slug(label), label })));
    else if (last.t === "fields") last.fields.push(...fieldRow(line, used));
    else if (last.t === "table") last.extra.push(...fieldRow(line, used));
    else fail(`unexpected line ${line}`);
  }
  for (const b of blocks) {
    if (b.t === "fields" && !b.fields.length) fail(`empty section ${b.title}`);
    if (b.t === "check" && (!b.items.length || new Set(b.items.map(i => i.k)).size !== b.items.length)) fail(`checklist ${b.title}`);
    if (b.t === "table" && !b.cols.length && !b.extra.length) fail(`empty table ${b.title}`);
  }
  if (!blocks.length) fail("no content");
  return {
    code, title, titleHi, department, class: cls as DocClass, anchor, area: opt.area ?? fail("no SOP area"), trigger: opt.trig ?? null, safety: opt.safety === "1",
    confidential: money || opt.conf === "1" || (department === "HR" && !OPEN_HR_CODES.has(code)), route: CLASS_ROUTE[cls as DocClass], extraRoles: opt.roles?.split(",") ?? [],
    spec: { v: 1, size: opt.size ?? "A4", blocks, signers }
  };
}
