import type { DocClass, DocRoute } from "./types.ts";

export const STAFF_ROLES = ["owner", "admin", "sales_manager", "sales", "production_manager", "production", "factory_manager", "dispatch_manager", "dispatch", "inventory_manager", "accounts", "quality", "viewer"] as const;
/** Money on any document is shown only to these roles. The database removes it for everyone else. */
export const MONEY_ROLES = ["owner", "admin", "accounts", "sales_manager"] as const;

export type Department = { code: string; label: string; labelHi: string; view: string[]; fill: string[]; verify: string[]; approve: string[] };
const ALL = [...STAFF_ROLES] as string[];
const FACTORY = ["production_manager", "factory_manager"];
const dept = (code: string, label: string, labelHi: string, fill: string[], verify: string[], approve: string[], view: string[] = ALL): Department => ({ code, label, labelHi, view, fill, verify, approve });

// Owner and admin may always view, fill, verify and approve; the lists name everyone else.
export const DEPARTMENTS: Department[] = [
  dept("FND", "Foundry", "फाउंड्री", ["production", "inventory_manager", "quality", ...FACTORY], ["quality", ...FACTORY], ["factory_manager", "quality"]),
  dept("BIL", "Billets", "बिलेट", ["production", "inventory_manager", "quality", ...FACTORY], ["quality", "inventory_manager", ...FACTORY], ["factory_manager", "quality"]),
  dept("PPC", "Production planning", "उत्पादन योजना", ["production", ...FACTORY], FACTORY, FACTORY),
  dept("EXT", "Extrusion", "एक्सट्रूज़न", ["production", "quality", ...FACTORY], ["quality", ...FACTORY], ["quality", ...FACTORY]),
  dept("DIE", "Die shop", "डाई शॉप", ["production", "quality", ...FACTORY], ["quality", ...FACTORY], FACTORY),
  dept("AGE", "Ageing", "एजिंग", ["production", "quality", ...FACTORY], ["quality", ...FACTORY], ["quality", ...FACTORY]),
  dept("MCH", "Secondary operations", "सेकेंडरी ऑपरेशन", ["production", "quality", ...FACTORY], ["quality", ...FACTORY], ["quality", ...FACTORY]),
  dept("QLT", "Quality", "गुणवत्ता", ["quality", "production", ...FACTORY], ["quality", ...FACTORY], ["quality", "factory_manager"]),
  dept("PKG", "Packing and dispatch", "पैकिंग व डिस्पैच", ["dispatch", "dispatch_manager", "inventory_manager", "production", ...FACTORY], ["dispatch_manager", "inventory_manager", "quality", ...FACTORY], ["dispatch_manager", "factory_manager"]),
  dept("FG", "Finished goods", "तैयार माल", ["inventory_manager", "dispatch", "dispatch_manager", ...FACTORY], ["inventory_manager", "dispatch_manager", "factory_manager"], ["inventory_manager", "factory_manager"]),
  dept("STR", "Stores", "स्टोर", ["inventory_manager", "production", ...FACTORY], ["inventory_manager", "quality", ...FACTORY], ["inventory_manager", "factory_manager"]),
  dept("PUR", "Purchase", "खरीद", ["inventory_manager", "accounts", ...FACTORY], ["inventory_manager", "accounts", "factory_manager"], ["accounts", "factory_manager"], ["owner", "admin", "inventory_manager", "accounts", "quality", ...FACTORY]),
  dept("MNT", "Maintenance", "रखरखाव", ["production", ...FACTORY], FACTORY, FACTORY),
  dept("SAL", "Sales", "बिक्री", ["sales", "sales_manager", "production_manager"], ["sales_manager", "production_manager", "factory_manager"], ["sales_manager", "factory_manager"], ["owner", "admin", "sales", "sales_manager", "accounts", "quality", "dispatch_manager", ...FACTORY]),
  dept("FIN", "Finance", "वित्त", ["accounts"], ["accounts"], ["accounts"], ["owner", "admin", "accounts"]),
  dept("CST", "Costing", "लागत", ["accounts"], ["accounts"], ["accounts"], ["owner", "admin", "accounts"]),
  dept("HR", "People", "मानव संसाधन", ["factory_manager"], ["factory_manager"], ["factory_manager"], ["owner", "admin", "factory_manager"]),
  dept("EHS", "Safety and environment", "सुरक्षा व पर्यावरण", ["production", "quality", "inventory_manager", "dispatch_manager", ...FACTORY], FACTORY, ["factory_manager"]),
  dept("SEC", "Security gate", "सुरक्षा द्वार", ["dispatch", "dispatch_manager", "inventory_manager", ...FACTORY], ["dispatch_manager", "inventory_manager", "factory_manager"], ["dispatch_manager", "factory_manager"]),
  dept("MGT", "Management", "प्रबंधन", ["factory_manager", "production_manager", "quality"], ["factory_manager"], ["factory_manager"], ["owner", "admin", "quality", "accounts", "sales_manager", "dispatch_manager", "inventory_manager", ...FACTORY]),
  dept("XDC", "Across departments", "अंतर-विभागीय", ["production", "quality", ...FACTORY], ["quality", ...FACTORY], ["factory_manager"]),
  dept("RPR", "Production reports", "उत्पादन रिपोर्ट", [], [], []),
  dept("RFN", "Foundry reports", "फाउंड्री रिपोर्ट", [], [], []),
  dept("RQL", "Quality reports", "गुणवत्ता रिपोर्ट", [], [], []),
  dept("RMN", "Maintenance reports", "रखरखाव रिपोर्ट", [], [], []),
  dept("RIN", "Stock and dispatch reports", "स्टॉक व डिस्पैच रिपोर्ट", [], [], []),
  dept("RMG", "Management reports", "प्रबंधन रिपोर्ट", [], [], [], ["owner", "admin", "quality", "accounts", "sales_manager", "dispatch_manager", "inventory_manager", ...FACTORY])
];
export const DEPARTMENT_BY_CODE = new Map(DEPARTMENTS.map(d => [d.code, d]));

/** Employee documents hold personal data; only these HR sheets are for the shop floor. */
export const OPEN_HR_CODES = new Set(["HR-04", "HR-06", "HR-07", "HR-08", "HR-18", "HR-19"]);

export const CLASS_LABEL: Record<DocClass, string> = {
  form: "Operational form", card: "Job card", register: "Register or logbook", inspect: "Inspection sheet", move: "Material movement", approve: "Approval or authorisation",
  tag: "Tag or label", mgmt: "Management report", sop: "Corrective action and SOP record", analysis: "Analytical report"
};
/** What has to happen before a document counts as complete. */
export const CLASS_ROUTE: Record<DocClass, DocRoute> = { form: "verify", card: "verify", register: "verify", inspect: "verify", move: "verify", approve: "verify_approve", sop: "verify_approve", mgmt: "verify", tag: "none", analysis: "none" };
