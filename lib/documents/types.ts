// Reports & Documents Centre: the shape of a controlled document.
export const FIELD_TYPES = ["text", "note", "num", "int", "money", "date", "time", "datetime", "yn", "pick"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** `src` binds the field to a source record: the value is shown, never retyped. Without `src` a person records it. */
export type DocField = { k: string; label: string; type: FieldType; req?: boolean; unit?: string; opts?: string[]; src?: string; user?: boolean };
export type DocColumn = { c: string; label: string; type: FieldType; unit?: string };
export type FieldsBlock = { t: "fields"; k: string; title: string; fields: DocField[] };
export type TableBlock = { t: "table"; k: string; title: string; list?: string; data?: string; dim?: string; cols: DocColumn[]; extra: DocField[]; blank: number };
export type CheckBlock = { t: "check"; k: string; title: string; items: { k: string; label: string }[] };
export type NoteBlock = { t: "note"; k: string; text: string };
export type DocBlock = FieldsBlock | TableBlock | CheckBlock | NoteBlock;
export type DocSpec = { v: 1; size: string; blocks: DocBlock[]; signers: string[] };

export const DOC_CLASSES = ["form", "card", "register", "inspect", "move", "approve", "tag", "mgmt", "sop", "analysis"] as const;
export type DocClass = (typeof DOC_CLASSES)[number];
export const DOC_ROUTES = ["none", "verify", "verify_approve"] as const;
export type DocRoute = (typeof DOC_ROUTES)[number];

export type DocType = {
  code: string; title: string; titleHi: string; department: string; class: DocClass; anchor: string; area: string;
  trigger: string | null; safety: boolean; confidential: boolean; route: DocRoute;
  /** Roles beyond the department defaults that may view a confidential document. */
  extraRoles: string[]; spec: DocSpec;
};

export const DOC_STATES = ["draft", "generated", "issued", "in_progress", "submitted", "pending_verification", "verified", "pending_approval", "approved", "returned", "rejected", "on_hold", "cancelled", "superseded", "archived"] as const;
export type DocState = (typeof DOC_STATES)[number];
