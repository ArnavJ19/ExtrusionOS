"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Upload } from "lucide-react";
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

  function handleUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const { currentTarget } = event;
    const file = currentTarget.files?.[0];
    currentTarget.value = "";
    if (file) void upload(file, { entityType, entityId, documentType: docType, notes });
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
        <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 bg-aluminium/30 p-6 transition hover:border-orange hover:bg-orange/5">
          <Upload className="h-5 w-5 text-slate-500" />
          <span className="text-sm font-bold text-slate-600">{uploading ? "Uploading..." : "Click to select file (PDF, Image, DXF, DWG — max 10 MB)"}</span>
          <input type="file" className="hidden" accept=".pdf,.jpg,.jpeg,.png,.webp,.dxf,.dwg,.csv,.xlsx" onChange={handleUpload} disabled={uploading} />
        </label>
        {retryAvailable ? <Button type="button" variant="secondary" disabled={uploading} onClick={() => void retry()}>Retry attachment</Button> : null}
      </CardContent>
    </Card>
  );
}
