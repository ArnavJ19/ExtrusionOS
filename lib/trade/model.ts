// Dealer inventory system: names, states and small shared rules. No figure is computed here; the database does that.
/** How money leaves for a supplier or a customer. */
export const PAID_BY = [["cash", "Cash"], ["upi", "UPI"], ["bank", "Bank transfer"], ["cheque", "Cheque"]] as const;
export const TRADE_HOME = "/ims";

export type TradeSite = { id: string; code: string; name: string; kind: string; can_sell: boolean; can_return_to_factory: boolean; is_active: boolean; closed_today: boolean };
export type SopItem = { k: string; label: string; required?: boolean };
export type TradeSop = { title: string; title_hi: string | null; checklist: SopItem[]; enforced: boolean };
export type TradeContext = {
  unit: { id: string; code: string; name: string; is_active: boolean; entity_relation: "same_entity" | "separate_entity" | null; valuation_method: string; settings: Record<string, unknown>; onboarded: boolean } | null;
  entity: Record<string, string | boolean | null> | null; super: boolean; hq: boolean; dealer_login: boolean; ai_company: boolean; app_role: string; user_id: string; today: string;
  units: { id: string; name: string }[]; sites: TradeSite[]; all_sites: { id: string; name: string }[]; roles: string[]; caps: string[]; sops: Record<string, TradeSop>;
  pending: { approvals: number; alerts: number };
};
type CapHolder = Pick<TradeContext, "super" | "caps">;
/** Decides which buttons are drawn. Every command checks the same right again in the database. */
export const can = (ctx: CapHolder, ...caps: string[]) => ctx.super || ctx.caps.includes("*") || caps.some(c => ctx.caps.includes(c));

export const TRADE_ROLES: Record<string, string> = {
  director: "Director", unit_admin: "Business unit administrator", inventory_manager: "Inventory manager", warehouse_manager: "Warehouse manager", store_supervisor: "Store supervisor", storekeeper: "Storekeeper",
  sales_manager: "Sales manager", sales_executive: "Sales executive", counter_sales: "Counter sales executive", procurement_manager: "Procurement manager", procurement_executive: "Procurement executive",
  finance_manager: "Finance manager", accounts_executive: "Accounts executive", dispatch_executive: "Dispatch executive", quality_inspector: "Quality inspector", auditor: "Auditor",
};

export type DocTypeInfo = { label: string; plural: string; group: "stock" | "sales" | "supply"; caps: string[]; create?: { href: string; label: string; caps: string[] }; print: string; board: string[] };
export const DOC_TYPES: Record<string, DocTypeInfo> = {
  enquiry: { label: "Customer enquiry", plural: "Enquiries", group: "sales", caps: ["quote"], create: { href: "/ims/enquiries/new", label: "New enquiry", caps: ["quote"] }, print: "CUSTOMER ENQUIRY", board: ["received", "clarification", "stock_exception", "ready"] },
  quotation: { label: "Quotation", plural: "Quotations", group: "sales", caps: ["quote", "finance_view"], create: { href: "/ims/quotes/new?type=quotation", label: "New quotation", caps: ["quote"] }, print: "QUOTATION", board: ["draft", "approval", "approved", "sent", "accepted"] },
  proforma: { label: "Proforma invoice", plural: "Proforma invoices", group: "sales", caps: ["quote", "finance_view"], create: { href: "/ims/quotes/new?type=proforma", label: "New proforma", caps: ["quote"] }, print: "PROFORMA INVOICE", board: ["draft", "approval", "approved", "sent", "accepted"] },
  order: { label: "Sales order", plural: "Sales orders", group: "sales", caps: ["view"], create: { href: "/ims/quotes/new?type=order", label: "New order", caps: ["order"] }, print: "SALES ORDER CONFIRMATION", board: ["confirmed", "partly_fulfilled"] },
  invoice: { label: "Sales invoice", plural: "Sales invoices", group: "sales", caps: ["sell", "finance_view", "dispatch", "pick"], create: { href: "/ims/counter", label: "Counter sale", caps: ["sell"] }, print: "TAX INVOICE", board: ["posted", "cancelled"] },
  credit_note: { label: "Credit note", plural: "Credit notes", group: "sales", caps: ["sell", "finance_view"], print: "CREDIT NOTE", board: ["posted"] },
  challan: { label: "Delivery challan", plural: "Delivery challans", group: "sales", caps: ["view"], print: "DELIVERY CHALLAN", board: ["dispatched", "delivered"] },
  customer_return: { label: "Customer return", plural: "Customer returns", group: "stock", caps: ["view"], create: { href: "/ims/returns/new", label: "Record a return", caps: ["return"] }, print: "CUSTOMER RETURN NOTE", board: ["received", "inspected"] },
  supplier_return: { label: "Supplier return", plural: "Supplier returns", group: "stock", caps: ["view"], print: "SUPPLIER RETURN NOTE", board: ["requested", "approved", "posted"] },
  receipt: { label: "Goods receipt", plural: "Goods receipts", group: "stock", caps: ["view"], create: { href: "/ims/receipts/new", label: "Receive material", caps: ["receive"] }, print: "GOODS RECEIPT NOTE", board: ["expected", "verifying", "approval"] },
  transfer: { label: "Stock transfer", plural: "Stock transfers", group: "stock", caps: ["view"], create: { href: "/ims/transfers/new", label: "New transfer", caps: ["transfer"] }, print: "STOCK TRANSFER NOTE", board: ["approval", "approved", "in_transit", "exception"] },
  count: { label: "Stock count", plural: "Stock counts", group: "stock", caps: ["view"], create: { href: "/ims/counts/new", label: "Start a count", caps: ["count"] }, print: "STOCK VERIFICATION SHEET", board: ["counting", "recount", "review"] },
  adjustment: { label: "Stock adjustment", plural: "Stock adjustments", group: "stock", caps: ["view"], print: "STOCK ADJUSTMENT AUTHORISATION", board: ["requested", "posted"] },
  cut: { label: "Cutting record", plural: "Cutting records", group: "stock", caps: ["view"], create: { href: "/ims/cutting/new", label: "Cut material", caps: ["cut"] }, print: "CUTTING INSTRUCTION AND RECORD", board: ["posted", "reversed"] },
  issue: { label: "Stock issue", plural: "Stock issues", group: "stock", caps: ["view"], print: "MATERIAL ISSUE NOTE", board: ["posted", "reversed"] },
  dispute: { label: "Dispute", plural: "Disputes", group: "stock", caps: ["view"], print: "EXCEPTION AND CORRECTIVE ACTION REPORT", board: ["open", "acknowledged", "responded", "reopened", "resolved"] },
  replenishment: { label: "Omalco request", plural: "Omalco requests", group: "supply", caps: ["view"], create: { href: "/ims/procurement/new?type=replenishment", label: "Request from Omalco", caps: ["replenish"] }, print: "REPLENISHMENT REQUEST", board: ["requested", "approved", "in_progress", "partly_received"] },
  requisition: { label: "Purchase requisition", plural: "Purchase requisitions", group: "supply", caps: ["procure", "procure_approve", "cost"], create: { href: "/ims/procurement/new?type=requisition", label: "New requisition", caps: ["procure"] }, print: "PURCHASE REQUISITION", board: ["requested", "approved"] },
  purchase_order: { label: "Purchase order", plural: "Purchase orders", group: "supply", caps: ["procure", "procure_approve", "cost"], create: { href: "/ims/procurement/new?type=purchase_order", label: "New purchase order", caps: ["procure"] }, print: "PURCHASE ORDER", board: ["approval", "approved", "sent", "partly_received"] },
};
export const isDocType = (v: string | undefined | null): v is keyof typeof DOC_TYPES & string => Boolean(v && Object.hasOwn(DOC_TYPES, v));

export const words = (v: string | null | undefined) => { const t = (v ?? "").replace(/_/g, " ").trim(); return t ? t[0].toUpperCase() + t.slice(1) : "—"; };
const GOOD = ["posted", "approved", "available", "fulfilled", "received", "delivered", "accepted", "converted", "closed", "matched", "resolved", "inspected", "staged"];
const BAD = ["cancelled", "rejected", "reversed", "damaged", "scrap", "exception", "expired", "lost", "short", "variance", "critical", "unresolved"];
const WAIT = ["approval", "requested", "verifying", "expected", "in_transit", "review", "recount", "quarantined", "hold", "clarification", "stock_exception", "partly_received", "partly_fulfilled", "high", "open", "reopened", "delayed", "omalco_checking", "onboarding_pending"];
export const statusTone = (s: string | null | undefined) => !s ? "bg-slate-100 text-slate-700" : GOOD.includes(s) ? "bg-emerald-100 text-emerald-900" : BAD.includes(s) ? "bg-rose-100 text-rose-900" : WAIT.includes(s) ? "bg-amber-100 text-amber-950" : "bg-sky-100 text-sky-900";

type Num = number | string | null | undefined;
export const qty = (v: Num, unit = "", digits = 3) => v === null || v === undefined || v === "" ? "—" : `${Number(v).toLocaleString("en-IN", { maximumFractionDigits: digits })}${unit ? ` ${unit}` : ""}`;
export const money = (v: Num) => v === null || v === undefined || v === "" ? "—" : Number(v).toLocaleString("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const fileSize = (bytes: Num) => { const n = Number(bytes ?? 0); return n < 1024 ? `${n} B` : n < 1048576 ? `${qty(n / 1024, "KB", 0)}` : qty(n / 1048576, "MB", 1); };
export const day = (v: string | null | undefined) => v ? new Date(v.length === 10 ? `${v}T00:00:00+05:30` : v).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }) : "—";
export const when = (v: string | null | undefined) => v ? new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "—";
export const feet = (mm: Num) => mm === null || mm === undefined ? "" : `${(Number(mm) / 304.8).toLocaleString("en-IN", { maximumFractionDigits: 2 })} ft`;
export const length = (mm: Num) => mm === null || mm === undefined ? "—" : `${qty(mm, "mm", 1)} (${feet(mm)})`;
export const todayIst = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

export const LENGTH_UNITS = [["ft", "ft"], ["m", "m"], ["mm", "mm"], ["in", "in"]] as const;
/** The same factors as private.trade_length_mm. */
export function toMm(value: string | number, unit: string): number | null {
  const n = Number(value), f = ({ mm: 1, cm: 10, m: 1000, ft: 304.8, in: 25.4 } as Record<string, number>)[unit];
  return Number.isFinite(n) && n > 0 && f ? Math.round(n * f * 10) / 10 : null;
}
export const PROFILE_UNITS = [["piece", "Pieces"], ["kg", "Kilograms"], ["bundle", "Bundles"], ["foot", "Running feet"], ["metre", "Running metres"], ["tonne", "Tonnes"]] as const;
export const CHARGES = [["cutting", "Cutting"], ["packaging", "Packaging"], ["handling", "Handling"], ["loading", "Loading"], ["transport", "Transport"], ["finishing", "Surface finishing"], ["other", "Other"]] as const;
export const BUSINESS_TYPES = [["proprietorship", "Proprietorship"], ["partnership", "Partnership"], ["llp", "LLP"], ["private_limited", "Private limited company"], ["public_limited", "Public limited company"], ["huf", "HUF"], ["trust_or_society", "Trust or society"], ["other", "Other"]] as const;
export const ACCOUNT_KINDS = [["current", "Current account"], ["savings", "Savings account"], ["cash_credit", "Cash credit account"], ["overdraft", "Overdraft account"]] as const;
/** What private.trade_onboarding_missing can name. */
export const ONBOARDING_FIELDS: Record<string, string> = { legal_name: "Legal name", business_type: "Type of business", gstin: "GSTIN", pan: "PAN", contact_person: "Contact person", phone: "Phone", email: "Email", address: "Address", city: "City", state_code: "State", pincode: "PIN code" };
export const PAY_MODES = [["cash", "Cash"], ["upi", "UPI"], ["bank", "Bank transfer"], ["cheque", "Cheque"], ["on_account", "From money on account"]] as const;

export const GST_STATES: [string, string][] = [["01", "Jammu & Kashmir"], ["02", "Himachal Pradesh"], ["03", "Punjab"], ["04", "Chandigarh"], ["05", "Uttarakhand"], ["06", "Haryana"], ["07", "Delhi"], ["08", "Rajasthan"], ["09", "Uttar Pradesh"], ["10", "Bihar"], ["11", "Sikkim"], ["12", "Arunachal Pradesh"], ["13", "Nagaland"], ["14", "Manipur"], ["15", "Mizoram"], ["16", "Tripura"], ["17", "Meghalaya"], ["18", "Assam"], ["19", "West Bengal"], ["20", "Jharkhand"], ["21", "Odisha"], ["22", "Chhattisgarh"], ["23", "Madhya Pradesh"], ["24", "Gujarat"], ["26", "Dadra & Nagar Haveli and Daman & Diu"], ["27", "Maharashtra"], ["29", "Karnataka"], ["30", "Goa"], ["31", "Lakshadweep"], ["32", "Kerala"], ["33", "Tamil Nadu"], ["34", "Puducherry"], ["35", "Andaman & Nicobar Islands"], ["36", "Telangana"], ["37", "Andhra Pradesh"], ["38", "Ladakh"]];
export const stateName = (code: string | null | undefined) => GST_STATES.find(([c]) => c === code)?.[1] ?? "";

export type NavEntry = { href: string; label: string; hi?: string; caps: string[]; note?: string };
export type NavSection = { title: string; items: NavEntry[] };
const docs = (type: string, label: string, hi?: string): NavEntry => ({ href: `/ims/documents?type=${type}`, label, hi, caps: DOC_TYPES[type].caps });
/** Stages of an Omalco dispatch as a dealer sees them. */
export const DISPATCH_STAGES: [string, string][] = [["on_the_way", "On the way"], ["delayed", "Delayed"], ["preparing", "Being prepared"], ["delivered", "Delivered"], ["returned", "Returned"]];
export const dispatchState = (d: { stage: string; review?: string | { state: string } | null }) => (typeof d.review === "string" ? d.review : d.review?.state) === "open" ? "omalco_checking" : d.stage;
/** The module menu. An entry shows only to people whose role at the dealer can use it. */
export const TRADE_NAV: NavSection[] = [
  { title: "Overview", items: [{ href: "/ims", label: "Dashboards", hi: "डैशबोर्ड", caps: ["view"] }, { href: "/ims/analytics", label: "Analytics", caps: ["view"] }, { href: "/ims/floor", label: "Floor mode", caps: ["view"] }, { href: "/ims/pin", label: "My PIN", caps: ["view"] }, { href: "/ims/phone", label: "Alerts on this phone", caps: ["view"] }, { href: "/ims/approvals", label: "Approval queue", hi: "स्वीकृति", caps: ["view"] }, { href: "/ims/alerts", label: "Alerts and exceptions", hi: "अलर्ट", caps: ["view"] }] },
  { title: "Inventory operations", items: [{ href: "/ims/scan", label: "Scan", hi: "स्कैन", caps: ["view"] }, docs("receipt", "Stock inward (GRN)", "माल प्राप्ति"), { href: "/ims/stock", label: "Stock register", hi: "स्टॉक", caps: ["view"] }, { href: "/ims/availability", label: "Do we have it?", caps: ["view"] }, { href: "/ims/stock?view=lots", label: "Bundles and QR", hi: "बंडल", caps: ["view"] }, { href: "/ims/locations", label: "Racks and bins", hi: "रैक", caps: ["view"] }, docs("transfer", "Stock transfers", "ट्रांसफर"), { href: "/ims/movements", label: "Movement ledger", hi: "मूवमेंट लेजर", caps: ["view"] },
    docs("cut", "Cutting and remnants", "कटिंग"), docs("count", "Physical verification", "गिनती"), { href: "/ims/audits", label: "Rack audits", caps: ["labels", "audit"] }, { href: "/ims/problems", label: "Problems from the floor", caps: ["view"] }, { href: "/ims/late", label: "Late work", caps: ["view"] }, { href: "/ims/checks", label: "Checks by the system", caps: ["*"] }, docs("adjustment", "Adjustments", "सुधार"), { href: "/ims/stock?view=lots&status=damaged", label: "Damaged stock", hi: "क्षतिग्रस्त", caps: ["view"] }, { href: "/ims/stock?view=lots&status=scrap", label: "Scrap", caps: ["view"] }, docs("issue", "Stock issues"), docs("customer_return", "Customer returns", "ग्राहक वापसी"), docs("supplier_return", "Supplier returns"), docs("dispute", "Disputes")] },
  { title: "Commercial operations", items: [{ href: "/ims/counter", label: "Counter sale", hi: "काउंटर बिक्री", caps: ["sell"] }, docs("enquiry", "Enquiries and AI"), docs("quotation", "Quotations"), docs("proforma", "Proforma invoices"), docs("order", "Sales orders"), { href: "/ims/picking", label: "Picking list", hi: "माल निकालना", caps: ["pick", "order"] }, { href: "/ims/offline", label: "Work offline", caps: ["view"] }, { href: "/ims/inbox", label: "Customer messages", caps: ["quote"] }, { href: "/ims/ai-sales", label: "AI sales", caps: ["ai", "ai_send"] }, { href: "/ims/messages", label: "Sent messages", caps: ["sell", "quote", "finance_view"] }, docs("challan", "Delivery challans"), docs("invoice", "Invoices"), docs("credit_note", "Credit notes"), { href: "/ims/care", label: "Requests and complaints", caps: ["quote", "sell", "customer", "return"] }, { href: "/ims/customers", label: "Customers and ledger", caps: ["customer", "finance_view", "sell"] }] },
  { title: "Procurement", items: [{ href: "/ims/reorder", label: "Reorder advice", caps: ["procure", "replenish", "cost"] }, docs("replenishment", "Omalco requests"), { href: "/ims/incoming", label: "Dispatches from Omalco", hi: "ओमाल्को से माल", caps: ["receive", "replenish", "procure", "finance_view"] }, docs("requisition", "Purchase requisitions"), docs("purchase_order", "Purchase orders"), { href: "/ims/planning", label: "Planning", caps: ["procure", "replenish", "cost", "price"] }] },
  { title: "Master data", items: [{ href: "/ims/products", label: "Products and accessories", caps: ["view"] }, { href: "/ims/prices", label: "Price lists", caps: ["price", "sell", "cost"] }, { href: "/ims/suppliers", label: "Suppliers", caps: ["supplier", "procure", "finance_view", "cost"] }] },
  { title: "Finance and closing", items: [{ href: "/ims/day", label: "End-of-day closing", hi: "दिन का समापन", caps: ["close_day", "finance_view"] }, { href: "/ims/books", label: "Books", caps: ["finance_view", "close_day"] }, { href: "/ims/finance", label: "Accounting entries", caps: ["finance_view"] }] },
  { title: "Governance", items: [{ href: "/ims/reports", label: "Reports and documents", caps: ["view"] }, { href: "/ims/packs", label: "Combined reports", caps: ["view"] }, { href: "/ims/papers", label: "Documents", caps: ["view"] }, { href: "/ims/records", label: "Statutory records", caps: ["finance_view", "audit"] }, { href: "/ims/procedures", label: "SOPs", caps: ["view"] }, { href: "/ims/activity", label: "Audit trail", caps: ["audit"] }, { href: "/ims/files", label: "Files", caps: ["audit"] }, { href: "/ims/history", label: "Earlier system records", caps: ["view"] }, { href: "/ims/settings", label: "Module settings", caps: ["*"] }, { href: "/ims/migration", label: "Data migration", caps: ["*"] }] },
];
export const navFor = (ctx: CapHolder) => TRADE_NAV.map(s => ({ ...s, items: s.items.filter(i => can(ctx, ...i.caps)) })).filter(s => s.items.length);

/** The last part of a scanned link, or the typed code. */
export const scanCode = (raw: string) => raw.trim().replace(/[?#].*$/, "").replace(/^.*\//, "");
/** Ledger entries with the balance after each one. */
export const runningBalance = <T extends { debit?: Num; credit?: Num }>(entries: T[]) => { let paise = 0; return entries.map((e, i) => { paise += Math.round((Number(e.debit ?? 0) - Number(e.credit ?? 0)) * 100); return { ...e, id: String(i), balance: paise / 100 }; }); };
