import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { Problem } from "@/components/modules/documents/parts";
import { readDocuments } from "@/lib/documents/server";
import { createClient } from "@/lib/supabase/server";

/** Where a printed QR code leads. The code holds only a random token; the sign-in and the role decide what opens. */
export default async function ScanLandingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params, valid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(token), read = valid ? await readDocuments<{ id: string }>("scan", { token }) : null;
  if (read?.ok && read.data?.id) { await (await createClient()).rpc("document_command" as never, { p_command: "log", p_payload: { id: read.data.id, action: "scan" } } as never); redirect(`/documents/generated/${read.data.id}`); }
  return <><PageHeader title="Document not found" backHref="/documents" backLabel="Reports & documents" /><Problem>This code does not match a document you may open. Check that you are signed in with your own account, or ask your supervisor.</Problem></>;
}
