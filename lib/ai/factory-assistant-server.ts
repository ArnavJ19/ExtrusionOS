import { createHash } from "node:crypto";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { getFeatureFlagsForCompany, isFeatureEnabled } from "@/lib/enterprise/features";
import { answerFactoryQuestion, draftFromFactoryRecord, reviewFactorySignals } from "@/lib/data/factory-assistant-records";
import type { RecordClient } from "@/lib/data/record-reads";
import type { SessionContext } from "@/types/app";
import { documentReference, drawingEstimate, factoryImageBytes, factoryRequestSchema, type FactoryProposal } from "./factory-assistant";
import { nvidiaDocumentVision, visionInstruction, type VisionImage } from "./providers/document-vision";

const imageInputSchema = z.strictObject({
  mime: z.enum(["image/jpeg", "image/png"]),
  base64: z.string().min(12).max(Math.ceil(factoryImageBytes / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  consent: z.literal(true),
});

export const factorySubmissionSchema = z.strictObject({
  requestId: z.string().guid(),
  command: factoryRequestSchema,
  sourceName: z.string().trim().max(180).optional(),
  image: imageInputSchema.optional(),
}).refine(({ command, image }) => !image || (command.mode === "intake" || command.mode === "drawing") && !command.text);

type Submission = z.infer<typeof factorySubmissionSchema>;
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const privateLog = "factory_assistant_interactions";

export async function factoryAssistantEnabled(db: RecordClient, actor: SessionContext) {
  return !actor.dealerId && isFeatureEnabled(await getFeatureFlagsForCompany(db, actor.companyId), "ai_assistant");
}

export async function documentVisionModel(db: RecordClient, actor: SessionContext) {
  // A photograph may contain material costs that cannot be redacted before transcription.
  if (!["owner", "admin", "accounts"].includes(actor.role) || !process.env.NVIDIA_API_KEY || !process.env.NVIDIA_DOCUMENT_VISION_MODEL) return null;
  const { data, error } = await db.from("company_settings_authorized")
    .select("ai_enabled, allow_external_ai, ai_provider").eq("company_id", actor.companyId).maybeSingle();
  if (error) return null;
  return data?.ai_enabled && data.allow_external_ai && data.ai_provider === "nvidia"
    ? process.env.NVIDIA_DOCUMENT_VISION_MODEL : null;
}

function imageBytes(image: VisionImage) {
  const buffer = Buffer.from(image.base64, "base64");
  const isPng = buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const isJpeg = buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
  if (buffer.length > factoryImageBytes || buffer.toString("base64") !== image.base64
    || (image.mime === "image/png" ? !isPng : !isJpeg)) return null;
  return buffer;
}

function interaction(db: ReturnType<typeof createAdminClient>, actor: SessionContext, requestId: string) {
  return db.from(privateLog).select("request_hash, status, result")
    .eq("company_id", actor.companyId).eq("user_id", actor.userId).eq("request_id", requestId).maybeSingle();
}

export async function readFactoryIntake(actor: SessionContext, requestId: string, kind: "customer_po" | "supplier_bill") {
  const { data, error } = await interaction(createAdminClient(), actor, requestId);
  if (error) throw error;
  const result = data?.status === "completed" ? data.result as FactoryProposal : null;
  return result?.mode === "intake" && result.kind === kind ? result : null;
}

export async function generateFactoryProposal(db: RecordClient, actor: SessionContext, input: Submission) {
  const { command, image, requestId } = input;
  const name = input.sourceName?.replace(/[\x00-\x1f\\/]/g, "_") || "Pasted document";
  const bytes = image ? imageBytes(image) : null;
  if (image && !bytes) return { status: 400, error: "Choose a valid JPEG or PNG image under 2 MB." } as const;
  if (!image && (command.mode === "intake" || command.mode === "drawing") && command.text.length < 10) {
    return { status: 400, error: "Enter at least 10 characters of source text." } as const;
  }
  const model = image ? await documentVisionModel(db, actor) : null;
  if (image && !model) return { status: 403, error: "Photo transcription is unavailable for this company. Enter the document text to continue." } as const;

  const admin = createAdminClient();
  const fileHash = bytes ? digest(bytes) : null;
  const requestHash = digest(JSON.stringify([actor.role, command, name, fileHash]));
  const previous = await interaction(admin, actor, requestId);
  if (previous.error) throw previous.error;
  if (previous.data) return { status: 409, error: "This request already ran. Submit a fresh request for current records." } as const;
  const instruction = command.mode === "drawing"
    ? "Read the title block, section area in mm², explicitly dimensioned circumscribing circle diameter and stated kg/m. Preserve precision and units. Never estimate from pixels."
    : "Read the document number, date, supplier or customer, item descriptions, quantity, units, rates and totals if present. Keep each item on its own line.";
  const prompt = image ? JSON.stringify({ instruction: visionInstruction, task: instruction, model, name, imageHash: fileHash })
    : JSON.stringify(command);
  const audit = (status: "completed" | "failed", result: object) => admin.from(privateLog).insert({
    company_id: actor.companyId, user_id: actor.userId, request_id: requestId, request_hash: requestHash,
    mode: command.mode, provider: model ? "nvidia" : "local", status, prompt, result,
  });
  let proposal: FactoryProposal;
  try {
    switch (command.mode) {
      case "ask":
        proposal = { mode: "ask", answer: await answerFactoryQuestion(db, actor, command.question) };
        break;
      case "signals":
        proposal = { mode: "signals", groups: await reviewFactorySignals(db, actor) };
        break;
      case "draft": {
        const draft = await draftFromFactoryRecord(db, actor, command.kind, command.id);
        if (!draft) return { status: 404, error: "The selected record is unavailable to your current role." } as const;
        proposal = { mode: "draft", answer: { title: draft.title, description: "Review the draft against its source before using it.", evidence: draft.evidence }, text: draft.text };
        break;
      }
      default: {
        const text = image && model
          ? await nvidiaDocumentVision(process.env.NVIDIA_API_KEY!, model).read(image, instruction)
          : command.text;
        if (command.mode === "drawing") proposal = drawingEstimate(text);
        else {
          const sourceHash = fileHash ?? digest(text);
          proposal = { mode: "intake", kind: command.kind, sourceName: name, sourceHash, text,
            ...documentReference(text), lines: text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 40) };
        }
      }
    }
  } catch {
    const logged = await audit("failed", { message: "Source or provider unavailable." });
    if (logged.error) throw logged.error;
    return { status: 503, error: "The source could not be read. Retry or enter the source text." } as const;
  }
  const saved = await audit("completed", proposal);
  if (saved.error?.code === "23505") return { status: 409, error: "This request already ran. Submit a fresh request for current records." } as const;
  if (saved.error) throw saved.error;
  return { status: 200, proposal, provider: model ? "nvidia" : "local" } as const;
}
