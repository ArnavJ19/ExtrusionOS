import { z } from "zod";

type UploadFileInput = {
  name: string;
  size: number;
  type?: string;
};

type UploadValidationOptions = {
  allowedExtensions: readonly string[];
  allowedMimeTypes: readonly string[];
  maxSizeBytes: number;
  label: string;
  allowEmptyMimeType?: boolean;
};

export const technicalDrawingUploadRules: UploadValidationOptions = {
  allowedExtensions: ["pdf", "png", "jpg", "jpeg", "webp", "dwg", "dxf", "dgn", "step", "stp", "iges", "igs", "sat", "stl", "3dm"],
  allowedMimeTypes: ["application/pdf", "image/png", "image/jpeg", "image/webp"],
  maxSizeBytes: 25 * 1024 * 1024,
  label: "technical drawing",
  allowEmptyMimeType: true,
};

export const maintenanceBillUploadRules: UploadValidationOptions = {
  allowedExtensions: ["pdf", "png", "jpg", "jpeg", "webp"],
  allowedMimeTypes: ["application/pdf", "image/png", "image/jpeg", "image/webp"],
  maxSizeBytes: 10 * 1024 * 1024,
  label: "maintenance bill",
};

export const technicalDocumentTypes = [
  "die_drawing", "profile_drawing", "cad_file", "dxf_file", "dwg_file",
  "trial_report", "nitriding_certificate", "die_correction_report",
  "die_inspection_certificate", "material_test_certificate",
  "chemical_composition_certificate", "quality_inspection_report",
  "customer_approval_document", "production_route_sheet",
  "costing_sheet", "technical_data_sheet", "compliance_certificate", "other"
] as const;

export const deliveryProofUploadRules: UploadValidationOptions = {
  ...maintenanceBillUploadRules,
  label: "proof of delivery",
};

const attachmentMimeTypes: Record<string, readonly string[]> = {
  pdf: ["application/pdf"],
  jpg: ["image/jpeg"],
  jpeg: ["image/jpeg"],
  png: ["image/png"],
  webp: ["image/webp"],
  dxf: ["image/vnd.dxf", "application/dxf"],
  dwg: ["image/vnd.dwg", "application/acad"],
  csv: ["text/csv", "application/vnd.ms-excel"],
  xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
};

export const technicalDocumentUploadRules: UploadValidationOptions = {
  allowedExtensions: Object.keys(attachmentMimeTypes),
  allowedMimeTypes: [...new Set(Object.values(attachmentMimeTypes).flat())],
  maxSizeBytes: maintenanceBillUploadRules.maxSizeBytes,
  label: "technical document",
};

export function validateTechnicalAttachment(file: UploadFileInput, isDeliveryProof: boolean) {
  const extension = getFileExtension(file.name);
  const mimeTypes = attachmentMimeTypes[extension] ?? [];
  const reportedType = file.type?.toLowerCase();
  const mimeType = reportedType && reportedType !== "application/octet-stream" ? reportedType : mimeTypes[0] ?? "";
  const validation = validateUploadFile({ name: file.name, size: file.size, type: mimeType },
    isDeliveryProof ? deliveryProofUploadRules : technicalDocumentUploadRules);
  if (!validation.ok) return { error: validation.error, mimeType: null };
  if (!mimeTypes.includes(mimeType)) return { error: "The file extension does not match its type.", mimeType: null };
  return { error: null, mimeType: extension === "dwg" || extension === "dxf" ? mimeTypes[0] : mimeType };
}

export const technicalAttachmentInput = z.strictObject({
  operation: z.enum(["prepare", "register"]),
  request: z.string().guid(),
  entityType: z.enum(["die", "profile", "dispatch"]),
  entityId: z.string().guid(),
  documentType: z.enum([...technicalDocumentTypes, "proof_of_delivery"]),
  fileName: z.string().trim().min(1).max(170),
  notes: z.string().trim().max(2000),
});

export function validateUploadFile(file: UploadFileInput, options: UploadValidationOptions) {
  const extension = getFileExtension(file.name);
  if (!extension || !options.allowedExtensions.includes(extension)) {
    return {
      ok: false,
      error: `${capitalize(options.label)} must be one of: ${options.allowedExtensions.map((item) => `.${item}`).join(", ")}.`,
    };
  }

  if (file.size <= 0) return { ok: false, error: `${capitalize(options.label)} cannot be empty.` };
  if (file.size > options.maxSizeBytes) return { ok: false, error: `${capitalize(options.label)} must be ${formatBytes(options.maxSizeBytes)} or smaller.` };

  const mimeType = file.type?.toLowerCase() ?? "";
  const mimeAllowed = options.allowedMimeTypes.includes(mimeType);
  const emptyMimeAllowed = options.allowEmptyMimeType && !mimeType;
  const cadExtension = isCadExtension(extension);
  if (!mimeAllowed && !emptyMimeAllowed && !cadExtension) {
    return { ok: false, error: `${capitalize(options.label)} file type is not allowed.` };
  }

  return { ok: true, error: null };
}

export function getFileExtension(fileName: string) {
  const lastSegment = fileName.trim().toLowerCase().split(/[\\/]/).pop() ?? "";
  const extension = lastSegment.includes(".") ? lastSegment.split(".").pop() ?? "" : "";
  return extension.replace(/[^a-z0-9]/g, "");
}

function isCadExtension(extension: string) {
  return ["dwg", "dxf", "dgn", "step", "stp", "iges", "igs", "sat", "stl", "3dm"].includes(extension);
}

function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function formatBytes(bytes: number) {
  const mb = bytes / (1024 * 1024);
  return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}
