import type { UserRole } from "../../types/app.ts";

export const ROLE_GUIDES_PATH = "/tasks/practice/guides";

export const roleGuides = {
  management: {
    title: "Owner and administrator",
    href: "/settings/go-live",
    steps: [
      "Review the open gates in Go-live gates. Each gate is mandatory; follow its source link to the owning workflow and have a second person confirm each recorded result.",
      "Record the result and reference for role walkthroughs, the staging rehearsal and the restore drill.",
      "Review opening balances and the signed cutover plan with Stores and Accounts before production release."
    ],
    check: "Check that each passing result has a date, reviewer and evidence reference."
  },
  sales: {
    title: "Sales and quotations",
    href: "/quotes",
    steps: [
      "Check the customer, current profile revision, finish, length and quantity on the enquiry.",
      "Review the weight, rate and validity in the quotation. Use the approval workflow when a margin or discount requires review.",
      "Use the accepted revision when converting to an order and confirm the delivery promise."
    ],
    check: "Match the order lines to the customer's accepted quotation revision."
  },
  planning: {
    title: "Production planning",
    href: "/production/press-planning",
    steps: [
      "Review the order line, approved profile recipe, compatible billet and die availability.",
      "Check the suggested slot against press capacity, the shift and die preparation before saving.",
      "Review the affected jobs and delivery dates when a press or die becomes unavailable."
    ],
    check: "Confirm whether the suggested date is feasible before Sales promises it."
  },
  press: {
    title: "Press station",
    href: "/production/workstation",
    steps: [
      "Open the assigned job and confirm the press, die and billet allocation shown on the workstation.",
      "Record billet pushes, measured output, scrap and stoppages as they happen.",
      "Review the recorded material totals and pass unresolved differences to the supervisor before completing the job."
    ],
    check: "Use actual measurements and hand over any open stoppage or material discrepancy."
  },
  quality: {
    title: "Quality bench",
    href: "/quality/work",
    steps: [
      "Open the correct job or stock batch and verify the applicable drawing and inspection plan.",
      "Record measurements against that plan using the calibrated instrument selected for the inspection.",
      "Keep failed material on hold and record the follow-up and re-inspection on the same workflow."
    ],
    check: "Match the inspection result and release decision to the actual lot label."
  },
  stores: {
    title: "Stores and cycle counting",
    href: "/inventory/warehouse",
    steps: [
      "Confirm the physical label, alloy or profile, location, ownership and measured quantity before posting a movement.",
      "Record the movement in the owning warehouse workflow and review the resulting balance.",
      "Use the blind count and independent review for any discrepancy that needs a correction."
    ],
    check: "Compare the posted quantity and custody location with the material label."
  },
  dispatch: {
    title: "Packing and dispatch",
    href: "/dispatches/loading",
    steps: [
      "Open the approved load and scan each bundle onto the correct vehicle.",
      "Match the manifest to the approved tare and gross readings and check the shipment documents.",
      "Record gate release and confirm that delivery evidence is attached to the same dispatch."
    ],
    check: "Leave any held or unmatched bundle out of the load and report the exception."
  },
  accounts: {
    title: "Accounts and collections",
    href: "/invoices",
    steps: [
      "Review the source order, delivered quantities and approved weight basis before issuing an invoice.",
      "Match the receipt against the invoice and bank amount. Review unresolved entries before confirming a match.",
      "Export the reviewed vouchers to Tally and reconcile customer balances before closing the period."
    ],
    check: "Use the saved invoice, payment or voucher reference to verify each entry."
  },
  dealer: {
    title: "Dealer orders and receipts",
    href: "/portal/dealer",
    steps: [
      "Check the available profile, length and finish before placing a dealer order.",
      "Follow order and dispatch progress from the dealer dashboard.",
      "Match the delivered bundles to the shipment and report any discrepancy through the receiving workflow."
    ],
    check: "Use the shipment reference when asking the factory to review a difference."
  },
  review: {
    title: "Read-only reviews",
    href: "/orders",
    steps: [
      "Use My Work or search to find the order or record you are reviewing.",
      "Open linked records to check the source of the current status or quantity.",
      "Give the owning team the record number and the specific discrepancy for follow-up."
    ],
    check: "Confirm the record number and date before sharing a discrepancy internally."
  }
} as const;

type RoleGuide = keyof typeof roleGuides;

const guidesByRole: Record<UserRole, RoleGuide> = {
  owner: "management", admin: "management", sales: "sales", sales_manager: "sales",
  factory_manager: "planning", production_manager: "planning", production: "press", quality: "quality",
  inventory_manager: "stores", dispatch: "dispatch", dispatch_manager: "dispatch", accounts: "accounts",
  dealer_admin: "dealer", dealer_staff: "dealer", viewer: "review"
};

export function roleGuideFor(role: UserRole, requested?: string) {
  const defaultKey = guidesByRole[role] ?? "review";
  const choices = role === "owner" || role === "admin"
    ? Object.keys(roleGuides) as RoleGuide[]
    : [defaultKey];
  const key = choices.find(choice => choice === requested) ?? defaultKey;
  return { key, choices, guide: roleGuides[key] };
}
