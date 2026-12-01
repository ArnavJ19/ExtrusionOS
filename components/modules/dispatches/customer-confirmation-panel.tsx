import { sendCustomerConfirmationAction } from "@/lib/actions/customer-confirmation";
import { confirmationRoles, customerDocumentOrigin, customerTokenSecret, type ConfirmationKind } from "@/lib/communications/customer-confirmation";
import { createClient } from "@/lib/supabase/server";
import { SendConfirmationForm } from "./customer-confirmation-form";
import { Section } from "@/components/modules/order-to-cash/ui";
import { fmtWhen } from "@/lib/order-to-cash/commands";

export async function CustomerConfirmationPanel({ kind, id, role, ready }: {
  kind: ConfirmationKind; id: string; role: string; ready: boolean;
}) {
  if (!confirmationRoles[kind].includes(role)) return null;
  const db = await createClient();
  const result = await db.rpc("fs_customer_confirmation_status", { p_kind: kind, p_id: id });
  const evidence = result.data as { confirmed_at?: string; confirmed_name?: string; issued_at?: string; revision?: number } | null;
  if (!ready && !evidence) return null;
  return <Section title={kind === "quote" ? "Customer quotation acceptance" : "Customer proof of delivery"}>
    {evidence?.confirmed_at ? <p className="text-sm">Confirmed by <strong>{evidence.confirmed_name}</strong> on {fmtWhen(evidence.confirmed_at)}{evidence.revision ? `, revision ${evidence.revision}` : ""}.</p>
      : ready && customerDocumentOrigin() && customerTokenSecret()
        ? <SendConfirmationForm action={sendCustomerConfirmationAction.bind(null, { kind, id })} />
        : <p className="text-sm text-slate-600">Registered-email confirmation is awaiting configuration.</p>}
    {evidence?.issued_at && !evidence.confirmed_at ? <p className="mt-2 text-sm text-slate-600">Link prepared {fmtWhen(evidence.issued_at)}.</p> : null}
  </Section>;
}
