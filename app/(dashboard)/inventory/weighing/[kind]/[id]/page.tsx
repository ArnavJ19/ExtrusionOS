import { notFound } from "next/navigation";
import { DocumentWeighingPanel } from "@/components/modules/dispatches/document-weighing-panel";
import { PageHeader } from "@/components/layout/page-header";
export default async function DocumentWeighingPage({params}:{params:Promise<{kind:string;id:string}>}) {
  const p=await params;if(p.kind!=="dispatch"&&p.kind!=="purchase_receipt")notFound();
  return <div className="space-y-5"><PageHeader title="Document weighing evidence" description="Read the current linked gross/tare evidence and review manual capture."/><DocumentWeighingPanel kind={p.kind} id={p.id}/></div>;
}
