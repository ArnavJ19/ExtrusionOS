import { z } from "zod";
import { reportFieldMap, reportFilterOperators, reportQueryFields } from "../reports/report-builder";
import { savedReportSchema } from "./schemas";

const requiredText = (label: string, max: number) => z.string().trim().min(1, `Enter ${label}`).max(max);
const optionalRecordId = z.string().uuid().or(z.literal("")).nullable().optional().transform(value => value || null);
const messageSources = ["quote", "order", "dispatch", "invoice", "payment", "task"] as const;

export const whatsappRecordSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("template"),
    requestId: z.string().uuid(),
    payload: z.object({
      template_name: requiredText("a template name", 200),
      template_category: requiredText("a template category", 200),
      body: requiredText("the template body", 10000),
    }).strict(),
  }).strict(),
  z.object({
    kind: z.literal("campaign"),
    requestId: z.string().uuid(),
    payload: z.object({
      campaign_name: requiredText("a campaign name", 200),
      trigger_event: requiredText("a trigger event", 200),
      delay_hours: z.number().int().min(0).max(2147483647),
      template_id: optionalRecordId,
    }).strict(),
  }).strict(),
  z.object({
    kind: z.literal("log"),
    requestId: z.string().uuid(),
    payload: z.object({
      customer_id: optionalRecordId,
      template_id: optionalRecordId,
      related_entity_type: z.enum(messageSources).nullable().optional(),
      related_entity_id: optionalRecordId,
      recipient_phone: requiredText("a recipient phone number", 80)
        .regex(/^\+?[0-9() .-]+$/, "Enter a valid recipient phone number")
        .refine(value => /[0-9]/.test(value), "Enter a valid recipient phone number"),
      message_body: requiredText("the message body", 10000),
    }).strict().refine(value => !value.related_entity_id || value.related_entity_type, {
      path: ["related_entity_type"],
      message: "Choose a type for the related record.",
    }),
  }).strict(),
]);

export const quotationSuggestionStatus = z.enum(["draft", "accepted", "rejected", "converted_to_quote"]);

export const markQuotationSuggestionSchema = z.object({
  id: z.string().uuid(),
  expected: z.enum(["draft", "accepted", "rejected"]),
  status: z.enum(["accepted", "rejected"]),
}).strict();

export const saveReportConfigurationSchema = z.object({
  requestId: z.string().uuid(),
  report: savedReportSchema.strict().superRefine((report, ctx) => {
    const source = report.data_source === "purchases" ? "packaging_material_purchases" : report.data_source;
    const selection = reportFieldMap[source];
    const queryFields = reportQueryFields(source);
    if (report.selected_fields.some(field => !selection?.includes(field))
      || new Set(report.selected_fields).size !== report.selected_fields.length) {
      ctx.addIssue({ code: "custom", path: ["selected_fields"], message: "Select valid, distinct columns for this report source." });
    }
    if (report.grouping && !queryFields.includes(report.grouping)) {
      ctx.addIssue({ code: "custom", path: ["grouping"], message: "Choose a grouping column available in this report source." });
    }
    report.filters.forEach((filter, index) => {
      if (!queryFields.includes(filter.field) || !reportFilterOperators(filter.field).includes(filter.operator)) {
        ctx.addIssue({ code: "custom", path: ["filters", index], message: "Choose a valid filter field and operator for this report source." });
      }
      const values = filter.value.split("|").map(value => value.trim());
      if (filter.operator === "between" && (values.length !== 2 || values.some(value => !value))) {
        ctx.addIssue({ code: "custom", path: ["filters", index, "value"], message: "Enter both values for the between filter, separated by |." });
      }
    });
    const { from, to } = report.date_range;
    if (from && to && from > to) {
      ctx.addIssue({ code: "custom", path: ["date_range", "to"], message: "Report end date must follow the start date." });
    }
  }),
}).strict();
