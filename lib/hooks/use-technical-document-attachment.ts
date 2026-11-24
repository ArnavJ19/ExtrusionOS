"use client";

import { useState } from "react";
import { toast } from "sonner";
import { technicalDocumentAttachmentAction } from "@/lib/actions/technical-document-attachments";
import { getErrorMessage } from "@/lib/utils/errors";
import { uploadTenantFile } from "@/lib/utils/files";
import { validateTechnicalAttachment } from "@/lib/validations/uploads";

type AttachmentSource = {
  entityType: "die" | "profile" | "dispatch";
  entityId: string;
  documentType: string;
  notes: string;
};

type PendingAttachment = {
  source: AttachmentSource;
  request: string;
  fileName: string;
  path: string;
  file?: Blob;
};

export function useTechnicalDocumentAttachment(onRegistered: (path: string, fileName: string) => void) {
  const [uploading, setUploading] = useState(false);
  const [pending, setPending] = useState<PendingAttachment | null>(null);

  async function register(attachment: PendingAttachment) {
    const { file, path, source, ...details } = attachment;
    let uploadError: unknown;
    if (file) {
      try {
        await uploadTenantFile("documents", path, file);
        setPending({ ...attachment, file: undefined });
      } catch (error) {
        uploadError = error;
      }
    }
    // A request can lose its response after Storage has accepted the object.
    const result = await technicalDocumentAttachmentAction({ ...source, ...details, operation: "register" });
    if (!result.success) {
      throw Error(uploadError ? getErrorMessage(uploadError, result.error) : result.error);
    }
    setPending(null);
    onRegistered(result.path, attachment.fileName);
  }

  async function upload(file: File, source: AttachmentSource) {
    const { error, mimeType } = validateTechnicalAttachment(file, source.entityType === "dispatch");
    if (!mimeType) {
      toast.error(error ?? "Select a supported attachment.");
      return;
    }
    setUploading(true);
    try {
      const request = crypto.randomUUID();
      const fileName = file.name.trim();
      const result = await technicalDocumentAttachmentAction({ ...source, request, fileName, operation: "prepare" });
      if (!result.success) throw Error(result.error);
      const body = file.type === mimeType ? file : file.slice(0, file.size, mimeType);
      const attachment = { file: body, source, request, fileName, path: result.path };
      setPending(attachment);
      await register(attachment);
    } catch (error) {
      toast.error(getErrorMessage(error, "Could not attach the file."));
    } finally {
      setUploading(false);
    }
  }

  async function retry() {
    if (!pending) return;
    setUploading(true);
    try {
      await register(pending);
    } catch (error) {
      toast.error(getErrorMessage(error, "Could not confirm the attachment."));
    } finally {
      setUploading(false);
    }
  }

  return { uploading, retryAvailable: pending !== null, upload, retry };
}
