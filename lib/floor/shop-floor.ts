// Shop floor operation and safety (FS-33, FS-34, FS-35, FS-59, FS-60, FS-87): command schemas for the database
// gateway public.ap_floor, the shared lists the screens show, and the pure rules they apply before the database
// re-checks them (QR labels, PIN shape, permit window, photo sizing, minutes waited). The database takes the
// company and the actor from the session; nothing here trusts a company from the browser.
import { z } from "zod";

export const FLOOR_ROLES = ["owner", "admin", "production_manager", "production", "factory_manager", "quality", "inventory_manager", "dispatch_manager", "dispatch",
  "sales_manager", "sales", "accounts"] as const;
export const FLOOR_READERS = [...FLOOR_ROLES, "viewer"] as const;
export const SAFETY_SUPERVISORS = ["owner", "admin", "factory_manager", "production_manager"] as const;
export const PPE_ROLES = ["owner", "admin", "factory_manager", "production_manager", "inventory_manager"] as const;
export const ROUTE_EDITORS = ["owner", "admin", "factory_manager"] as const;

export const DEPARTMENTS = ["maintenance", "die_shop", "quality", "material"] as const;
export type Department = (typeof DEPARTMENTS)[number];
export const STATIONS = ["press", "saw", "ageing", "qc_bench", "packing", "gate", "furnace", "stores"] as const;
export type Station = (typeof STATIONS)[number];
export const INCIDENT_KINDS = ["near_miss", "first_aid", "injury", "property_damage", "fire", "environment"] as const;
export type IncidentKind = (typeof INCIDENT_KINDS)[number];
export const SEVERITIES = ["low", "medium", "high", "critical"] as const;
export const INCIDENT_STATUSES = ["reported", "investigating", "action_open", "closed"] as const;
export const ROOT_CAUSES = { unsafe_act: "Unsafe act", unsafe_condition: "Unsafe condition", equipment_failure: "Equipment failure", procedure_gap: "No or unclear procedure",
  training_gap: "Training gap", ppe: "PPE missing or not used", other: "Other" } as const;
export const PERMIT_TYPES = { hot_work: "Hot work", confined_space: "Confined space", work_at_height: "Work at height", electrical_isolation: "Electrical isolation" } as const;
export type PermitType = keyof typeof PERMIT_TYPES;
/** The precautions a supervisor confirms before issuing each permit type (mirrors private.fsf_permit_keys). */
export const PERMIT_PRECAUTIONS: Record<PermitType, Record<string, string>> = {
  hot_work: { combustibles_cleared: "Combustibles cleared 10 m around the job", extinguisher_ready: "Fire extinguisher at the job", fire_watch_named: "Fire watch named for 30 min after",
    cylinders_secured: "Gas cylinders upright and chained", sparks_screened: "Sparks screened from people and cables" },
  confined_space: { atmosphere_tested: "Atmosphere tested (O₂, gas) before entry", ventilation_running: "Ventilation running", standby_named: "Standby person named at the entry",
    rescue_ready: "Rescue equipment ready", entry_log_kept: "Entry and exit log kept" },
  work_at_height: { harness_inspected: "Harness inspected and worn", anchor_checked: "Anchor point checked", area_below_barricaded: "Area below barricaded",
    ladder_scaffold_tagged: "Ladder / scaffold inspected and tagged", crane_movement_stopped: "Overhead crane movement stopped" },
  electrical_isolation: { supply_isolated: "Supply isolated at the panel", lock_and_tag_applied: "Lock and tag applied", zero_voltage_verified: "Zero voltage verified with a tester",
    stored_energy_released: "Stored hydraulic / capacitor energy released", keys_with_holder: "Lock keys kept by the permit holder" }
};
export const PERMIT_STATUS_LABELS = { requested: "Waiting for issue", issued: "Issued — sign on at site", active: "Work in progress", closed: "Signed off", cancelled: "Cancelled" } as const;
export const PPE_ITEMS = { safety_shoes: "Safety shoes", helmet: "Helmet", heat_gloves: "Heat gloves", cut_gloves: "Cut-resistant gloves", aluminised_apron: "Aluminised apron",
  face_shield: "Face shield", goggles: "Goggles", ear_protection: "Ear plugs / muffs", respirator: "Respirator", high_vis_vest: "High-visibility vest", other: "Other" } as const;
export const PPE_RETURN = { worn_out: "Worn out", damaged: "Damaged", lost: "Lost", left_company: "Left the company" } as const;
export const MEDIA_PARENTS = ["help_call", "safety_incident", "safety_permit", "checklist_run", "breakdown", "ncr",
  "quality_inspection", "containment", "complaint", "finishing_job", "dispatch", "die"] as const;
export type MediaParent = (typeof MEDIA_PARENTS)[number];
export const MEDIA_BUCKET = "floor-media";
export const MEDIA_MAX_BYTES = 5 * 1024 * 1024;
export const VOICE_MAX_SECONDS = 60;
export const OPERATOR_TOKEN_MINUTES = 15;

/** Where each station's own capture screen lives (the floor hub links to the guarded workflow, it does not copy it). */
export const STATION_WORK: Record<Station, { href: string; roles: readonly string[] } | null> = {
  press: { href: "/production/workstation", roles: ["owner", "admin", "production_manager", "production", "factory_manager"] },
  saw: { href: "/mobile/jobs", roles: ["owner", "admin", "production_manager", "production", "factory_manager"] },
  ageing: { href: "/mobile/jobs", roles: ["owner", "admin", "production_manager", "production", "factory_manager"] },
  qc_bench: { href: "/mobile/quality", roles: ["owner", "admin", "quality", "production_manager", "factory_manager"] },
  packing: { href: "/mobile/dispatch/bundles", roles: ["owner", "admin", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch"] },
  gate: { href: "/dispatches/gate", roles: ["owner", "admin", "dispatch_manager", "dispatch", "factory_manager"] },
  furnace: { href: "/foundry", roles: ["owner", "admin", "production_manager", "production", "factory_manager"] },
  stores: { href: "/inventory", roles: ["owner", "admin", "inventory_manager", "factory_manager"] }
};
/** The daily checklist that belongs to each station. */
export const STATION_CHECKLIST: Record<Station, "furnace" | "press" | "general"> = {
  press: "press", furnace: "furnace", saw: "general", ageing: "general", qc_bench: "general", packing: "general", gate: "general", stores: "general"
};

// ---------------------------------------------------------------------------------------------------------- QR labels
/** Press QR labels printed from /floor/labels carry "EOS-M:<machine id>"; operator badges carry "OP-XXXXXXXXXX". */
export type FloorScan = { kind: "machine"; id: string } | { kind: "badge"; code: string } | { kind: "unknown" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function machineLabel(id: string) { return `EOS-M:${id}`; }
export function parseFloorScan(raw: string): FloorScan {
  const text = String(raw ?? "").trim();
  const machine = /^EOS-M:(.+)$/i.exec(text);
  if (machine && UUID.test(machine[1])) return { kind: "machine", id: machine[1].toLowerCase() };
  if (/^OP-[A-Z0-9]{10}$/i.test(text)) return { kind: "badge", code: text.toUpperCase() };
  return { kind: "unknown" };
}

// ---------------------------------------------------------------------------------------------------------- pure rules
/** Mirrors the PIN rule in the database: 4 to 6 digits, not one repeated digit, not a run like 1234. */
export function pinProblem(pin: string): string | null {
  if (!/^[0-9]{4,6}$/.test(pin)) return "The PIN must be 4 to 6 digits.";
  if (/^(.)\1+$/.test(pin) || ["1234", "12345", "123456", "4321", "54321", "654321", "0123", "01234", "012345"].includes(pin)) return "Choose a PIN that is harder to guess (not repeated or sequential digits).";
  return null;
}

/** A permit runs at most 12 hours and cannot start more than an hour ago. */
export function permitWindowProblem(from: Date, until: Date, now = new Date()): string | null {
  if (Number.isNaN(from.getTime()) || Number.isNaN(until.getTime())) return "Enter the start and end.";
  if (from.getTime() < now.getTime() - 3600e3) return "A permit cannot start in the past.";
  if (until <= from) return "The end must be after the start.";
  if (until.getTime() - from.getTime() > 12 * 3600e3) return "A permit lasts at most 12 hours. Raise a new one for the next shift.";
  return null;
}

/** Size a photo to fit within `max` pixels on the long side, keeping its shape (never enlarging). */
export function fitWithin(width: number, height: number, max = 1600): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 0, height: 0 };
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** Whole minutes since an instant (0 for the future), for "waiting 7 min". */
export function minutesSince(iso: string | null | undefined, now = Date.now()): number {
  if (!iso) return 0;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 60000)) : 0;
}

/** The file extension the storage path must carry for a media type. */
export function mediaExtension(mime: string): string | null {
  return ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/mpeg": "mp3" } as Record<string, string>)[mime.split(";")[0].trim()] ?? null;
}
export function mediaPath(companyId: string, parent: MediaParent, parentId: string, fileId: string, mime: string): string | null {
  const ext = mediaExtension(mime);
  return ext ? `${companyId}/${parent}/${parentId}/${fileId}.${ext}` : null;
}

/** DD-MM-YYYY in India time (FS-35: Indian formats on floor screens). */
export function indianDate(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00+05:30`) : new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  const p = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric" }).formatToParts(d);
  const get = (type: string) => p.find(x => x.type === type)?.value ?? "";
  return `${get("day")}-${get("month")}-${get("year")}`;
}
/** DD-MM-YYYY HH:MM in India time. */
export function indianDateTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  const time = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
  return `${indianDate(d)} ${time}`;
}
/** Lakh and crore grouping: 1234567.5 → "12,34,567.5". */
export function indianNumber(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-IN", { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(value);
}

// ---------------------------------------------------------------------------------------------------------- schemas
const uuid = z.string().guid();
const page = z.number().int().min(1).max(100000).optional();
const text = (min: number, max: number, label: string) => z.string().trim().min(min, `${label} must be at least ${min} characters`).max(max, `${label} must be at most ${max} characters`);
const optText = (min: number, max: number, label: string) => text(min, max, label).optional().or(z.literal("").transform(() => undefined));
const iso = z.string().datetime({ offset: true });
const token = { operator_token: uuid.optional() };
const search = z.string().trim().max(80).optional();

export const floorCommands = {
  pin_status: z.object({}).strict(),
  pin_set: z.object({ pin: z.string().regex(/^[0-9]{4,6}$/, "The PIN must be 4 to 6 digits.") }).strict(),
  badge_issue: z.object({ user_id: uuid }).strict(),
  operators: z.object({ search, page }).strict(),
  operator_verify: z.object({ user_id: uuid.optional(), badge_code: z.string().regex(/^OP-[A-Za-z0-9]{10}$/).optional(), pin: z.string().regex(/^[0-9]{4,6}$/).optional() }).strict()
    .refine(v => !!v.user_id || !!v.badge_code, { message: "Choose your name or scan your badge" }),
  operator_status: z.object({ operator_token: uuid }).strict(),
  operator_end: z.object({ operator_token: uuid }).strict(),
  stations: z.object({}).strict(),
  help_raise: z.object({ request_id: uuid, department: z.enum(DEPARTMENTS), station: z.enum(STATIONS), machine_id: uuid.optional(), note: optText(2, 300, "Note"), ...token }).strict(),
  help_ack: z.object({ id: uuid, ...token }).strict(),
  help_resolve: z.object({ id: uuid, resolution: text(3, 300, "What was done"), ...token }).strict(),
  help_cancel: z.object({ id: uuid, reason: text(5, 300, "Reason"), ...token }).strict(),
  help_board: z.object({}).strict(),
  help_get: z.object({ id: uuid }).strict(),
  help_history: z.object({ page, department: z.enum(DEPARTMENTS).optional(), status: z.enum(["open", "acknowledged", "resolved", "cancelled"]).optional(), search,
    sort: z.enum(["newest", "oldest", "slowest"]).optional() }).strict(),
  help_report: z.object({ days: z.number().int().min(1).max(365).optional() }).strict(),
  help_routes: z.object({}).strict(),
  help_route_set: z.object({ department: z.enum(DEPARTMENTS), user_ids: z.array(uuid).max(5) }).strict(),
  wall: z.object({}).strict(),
  incident_report: z.object({ request_id: uuid, kind: z.enum(INCIDENT_KINDS), severity: z.enum(SEVERITIES), occurred_at: iso.optional(), area: text(2, 80, "Where"),
    machine_id: uuid.optional(), description: text(10, 1000, "What happened"), immediate_action: optText(2, 600, "Immediate action"), injured_person: optText(2, 80, "Injured person"),
    lost_time: z.boolean().optional(), ...token }).strict()
    .refine(v => !["first_aid", "injury"].includes(v.kind) || !!v.injured_person, { message: "Name the injured person", path: ["injured_person"] }),
  incident_investigate: z.object({ id: uuid, root_cause_category: z.enum(Object.keys(ROOT_CAUSES) as [keyof typeof ROOT_CAUSES, ...(keyof typeof ROOT_CAUSES)[]]), root_cause: text(10, 1000, "Root cause") }).strict(),
  incident_action: z.object({ id: uuid, title: text(5, 160, "Action"), description: optText(2, 600, "Details"), assigned_to: uuid, due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a due date") }).strict(),
  incident_close: z.object({ id: uuid, closure_note: text(10, 600, "Closure note") }).strict(),
  incident_get: z.object({ id: uuid }).strict(),
  incidents: z.object({ page, status: z.enum(["reported", "investigating", "action_open", "closed", "open"]).optional(), kind: z.enum(INCIDENT_KINDS).optional(), search,
    sort: z.enum(["newest", "oldest", "severity"]).optional() }).strict(),
  safety_overview: z.object({}).strict(),
  permit_request: z.object({ permit_type: z.enum(Object.keys(PERMIT_TYPES) as [PermitType, ...PermitType[]]), area: text(2, 80, "Where"), machine_id: uuid.optional(),
    work_description: text(10, 600, "Work to be done"), workers: z.array(text(2, 80, "Worker name")).min(1, "Name the people doing the work").max(10),
    precautions: z.record(z.string(), z.boolean()).optional(), isolation_points: optText(3, 300, "Isolation points"), gas_test: optText(3, 120, "Gas test reading"), valid_from: iso, valid_until: iso }).strict(),
  permit_issue: z.object({ id: uuid, precautions: z.record(z.string(), z.boolean()).optional() }).strict(),
  permit_sign_on: z.object({ id: uuid }).strict(),
  permit_close: z.object({ id: uuid, note: text(5, 300, "Sign-off note") }).strict(),
  permit_cancel: z.object({ id: uuid, reason: text(5, 300, "Reason") }).strict(),
  permit_get: z.object({ id: uuid }).strict(),
  permits: z.object({ page, status: z.enum(["requested", "issued", "active", "closed", "cancelled", "live"]).optional(), permit_type: z.enum(Object.keys(PERMIT_TYPES) as [PermitType, ...PermitType[]]).optional(), search }).strict(),
  checklist_templates: z.object({}).strict(),
  checklist_today: z.object({}).strict(),
  checklist_submit: z.object({ request_id: uuid, template_id: uuid, machine_id: uuid.optional(), answers: z.record(z.string(), z.enum(["ok", "not_ok", "na"])), notes: z.record(z.string(), z.string().max(300)).optional(), ...token }).strict(),
  checklist_get: z.object({ id: uuid }).strict(),
  checklist_runs: z.object({ page, failed_only: z.boolean().optional(), search }).strict(),
  ppe_issue: z.object({ employee_user_id: uuid.optional(), employee_name: optText(2, 80, "Employee name"), item: z.enum(Object.keys(PPE_ITEMS) as [keyof typeof PPE_ITEMS, ...(keyof typeof PPE_ITEMS)[]]),
    item_detail: optText(2, 80, "Item"), size: optText(1, 12, "Size"), quantity: z.number().int().min(1).max(20).optional(), replace_after_days: z.number().int().min(1).max(730).optional(), note: optText(2, 300, "Note") }).strict()
    .refine(v => !!v.employee_user_id || !!v.employee_name, { message: "Name the employee", path: ["employee_name"] }),
  ppe_return: z.object({ id: uuid, condition: z.enum(Object.keys(PPE_RETURN) as [keyof typeof PPE_RETURN, ...(keyof typeof PPE_RETURN)[]]) }).strict(),
  ppe_list: z.object({ page, search, item: z.enum(Object.keys(PPE_ITEMS) as [keyof typeof PPE_ITEMS, ...(keyof typeof PPE_ITEMS)[]]).optional(), due_only: z.boolean().optional() }).strict(),
  add_media: z.object({ parent_kind: z.enum(MEDIA_PARENTS), parent_id: uuid, kind: z.enum(["photo", "voice"]), storage_path: z.string().min(20).max(400),
    mime_type: z.enum(["image/jpeg", "image/png", "image/webp", "audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg"]), size_bytes: z.number().int().min(1).max(MEDIA_MAX_BYTES),
    duration_seconds: z.number().int().min(1).max(120).optional() }).strict(),
  media: z.object({ parent_kind: z.enum(MEDIA_PARENTS), parent_id: uuid }).strict(),
  sync_conflicts: z.object({ page, state: z.enum(["open", "resolved", "all"]).optional() }).strict()
};
export type FloorCommand = keyof typeof floorCommands;
export const FLOOR_READS = ["pin_status", "operators", "operator_status", "stations", "help_board", "help_get", "help_history", "help_report", "help_routes", "wall", "incident_get",
  "incidents", "safety_overview", "permit_get", "permits", "checklist_templates", "checklist_today", "checklist_get", "checklist_runs", "ppe_list", "media", "sync_conflicts"] as const;
/** Entries a phone may keep while offline and send once (public.ap_offline allows the same three). */
export const FLOOR_OFFLINE_COMMANDS = ["help_raise", "incident_report", "checklist_submit"] as const;
