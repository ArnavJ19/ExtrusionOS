import { QRCodeSVG } from "qrcode.react";
import { validateInvoicePaymentToken } from "@/lib/financials/payment-link";
import { inr } from "@/lib/order-to-cash/commands";
import { invoiceUpiUri, type InvoicePayee } from "@/lib/financials/upi";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const metadata = { title: "Invoice payment", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function InvoicePaymentPage({ params }: { params: Promise<{ token: string }> }) {
  const id = validateInvoicePaymentToken((await params).token);
  const result = id ? await createAdminClient().rpc("fs_public_invoice_payment_details", { p_invoice: id }) : null;
  const payment = result?.error ? undefined : (result?.data as InvoicePayee[] | null)?.[0];
  const uri = payment && invoiceUpiUri(payment);

  return <main className="mx-auto max-w-lg space-y-5 p-6 pt-12">
    <h1 className="text-2xl font-black">Invoice payment</h1>
    {payment && uri ? <section className="space-y-4 rounded-2xl border bg-white p-5">
      <p className="text-sm text-neutral-600">{payment.payee_name} / {payment.invoice_number}</p>
      <p className="text-3xl font-black">{inr(payment.balance)}</p>
      <QRCodeSVG value={uri} size={192} marginSize={4} role="img" aria-label="UPI payment QR code" />
      <a className="inline-flex min-h-11 items-center rounded-xl bg-neutral-950 px-4 text-sm font-bold text-white" href={uri}>Open UPI app</a>
      <p className="break-all text-sm text-neutral-600">Payee {payment.upi_id}</p>
    </section> : <p className="rounded-xl border p-4">This invoice has no payment available at this link. Check with the issuer for the current balance.</p>}
  </main>;
}
