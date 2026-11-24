"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AttachmentDropZone } from "@/components/ui/attachment-drop-zone";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useTechnicalDocumentAttachment } from "@/lib/hooks/use-technical-document-attachment";
import { technicalDocumentTypes } from "@/lib/validations/uploads";

type Props = {
  entityType: "die" | "profile";
  entityId: string;
  onUploaded?: () => void;
};

export function TechnicalDocumentUpload({ entityType, entityId, onUploaded }: Props) {
  const router = useRouter();
  const documentTypeLabel = useId();
  const [docType, setDocType] = useState("other");
  const [notes, setNotes] = useState("");

  const { uploading, retryAvailable, upload, retry } = useTechnicalDocumentAttachment((_, fileName) => {
    toast.success(`Document "${fileName}" uploaded`);
    setNotes("");
    onUploaded?.();
    router.refresh();
  });

  function handleUpload(file: File) {
    void upload(file, { entityType, entityId, documentType: docType, notes });
  }

  return (
    <Card>
      <CardHeader><h2 className="section-title">Upload Technical Document</h2></CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1.5">
            <span id={documentTypeLabel} className="form-label">Document type</span>
            <select aria-labelledby={documentTypeLabel} className="form-input" value={docType} onChange={(e) => setDocType(e.target.value)}>
              {technicalDocumentTypes.map((t) => <option key={t} value={t}>{t.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}</option>)}
            </select>
          </label>
          <label className="block space-y-1.5">
            <span className="form-label">Notes (optional)</span>
            <input className="form-input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Rev 3, customer spec" />
          </label>
        </div>
        <AttachmentDropZone onFile={handleUpload} busy={uploading} accept=".pdf,.jpg,.jpeg,.png,.webp,.dxf,.dwg,.csv,.xlsx"
          label="Choose, drop or paste a file (PDF, image, DXF, DWG — max 10 MB)" hint="Click, drop a file, or click here and press Ctrl+V to paste a screenshot." />
        {retryAvailable ? <Button type="button" variant="secondary" disabled={uploading} onClick={() => void retry()}>Retry upload</Button> : null}
      </CardContent>
    </Card>
  );
}
