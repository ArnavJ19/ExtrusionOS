import { z } from "zod";

const uuid = z.string().guid();
const day = z.string().date();
const amount = z.number().min(0).max(99999999999999.99);
const text = (min: number, max: number, label: string) => z.string().trim().min(min, `${label} must be at least ${min} characters`).max(max)
  .refine(value => !Array.from(value).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127), `${label} contains a control character`);
const INBOX_APPROVERS = ["owner","admin","sales_manager","accounts"] as const;
const FINANCE_APPROVERS = ["owner", "admin", "accounts"] as const;
const STOCK_APPROVERS = ["owner", "admin", "inventory_manager", "factory_manager"] as const;
const CONCESSION_APPROVERS = ["owner", "admin", "quality"] as const;
const FLOOR_APPROVERS = ["owner", "admin"] as const;

export const AUTHORITY_TYPES = {
  quote: "Quotation approval", low_margin_quote: "Low-margin quotation", expense: "Expense", discount: "Discount", credit_limit_override: "Credit-limit override",
  stock_adjustment: "Stock adjustment", write_off: "Write-off", purchase_order: "Purchase order", payment: "Payment", concession: "Quality concession", price_override: "Price override",
} as const;
export type AuthorityType = keyof typeof AUTHORITY_TYPES;
/** Phase 11 connected the last four types (discount, payment, concession, price override); every type is enforced once a rule exists. */
export const ENFORCED_AUTHORITY_TYPES: AuthorityType[] = ["quote", "low_margin_quote", "expense", "discount", "price_override", "purchase_order", "payment",
  "credit_limit_override", "write_off", "stock_adjustment", "concession"];
export const APPROVER_ROLES = ["owner", "admin", "sales_manager", "accounts", "factory_manager", "production_manager", "inventory_manager", "dispatch_manager", "quality"] as const;
export type ApproverRole = (typeof APPROVER_ROLES)[number];
/** Each connected workflow limits rules to the roles that can open its approvals. */
export function approverRolesFor(type: AuthorityType): readonly ApproverRole[] {
  if (type === "stock_adjustment") return STOCK_APPROVERS;
  if (type === "purchase_order" || type === "credit_limit_override" || type === "write_off" || type === "payment") return FINANCE_APPROVERS;
  if (type === "concession") return CONCESSION_APPROVERS;
  if (type === "price_override") return FLOOR_APPROVERS;
  return INBOX_APPROVERS;
}
const rolesFit = (v: { transaction_type: AuthorityType; approver_roles: string[]; second_approver_roles: string[] | null }) => {
  const valid = approverRolesFor(v.transaction_type) as readonly string[];
  return [...v.approver_roles, ...(v.second_approver_roles ?? [])].every(r => valid.includes(r));
};
const authorityType = z.enum(Object.keys(AUTHORITY_TYPES) as [AuthorityType, ...AuthorityType[]]);
const approver = z.enum(APPROVER_ROLES);
export const authorityCommands = {
  overview: z.object({}).strict(),
  save_rule: z.object({ transaction_type: authorityType, min_amount: amount, max_amount: amount.nullable(), approver_roles: z.array(approver).min(1, "Choose at least one approving role").max(6),
    second_approver_from: amount.nullable(), second_approver_roles: z.array(approver).max(6).nullable(), reason: text(5, 300, "Reason"), replaces: uuid.optional() }).strict()
    .refine(v => v.max_amount === null || v.max_amount > v.min_amount, "The band must end above where it starts")
    .refine(v => v.second_approver_from === null || (v.second_approver_from >= v.min_amount && (v.max_amount === null || v.second_approver_from < v.max_amount)), "The second-approver amount must fall inside the band")
    .refine(v => ENFORCED_AUTHORITY_TYPES.includes(v.transaction_type), "Choose a workflow connected to approval authority")
    .refine(rolesFit, "Choose approvers with access to this workflow"),
  retire_rule: z.object({ id: uuid, reason: text(5, 300, "Reason") }).strict(),
  delegate: z.object({ from_user: uuid, to_user: uuid, starts_on: day, ends_on: day, transaction_types: z.array(authorityType).max(11).optional(), reason: text(5, 300, "Reason") }).strict()
    .refine(v => v.from_user !== v.to_user, "Choose two different people").refine(v => v.ends_on >= v.starts_on, "The leave must end on or after it starts"),
  revoke_delegation: z.object({ id: uuid }).strict(),
  report: z.object({ month: day.optional() }).strict(),
  awaiting: z.object({}).strict(),
};
