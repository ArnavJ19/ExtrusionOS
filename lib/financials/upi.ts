export type InvoicePayee = {
  upi_id: string;
  payee_name: string;
  reference: string;
  invoice_number: string;
  balance: number;
};

export function invoiceUpiUri(payee: InvoicePayee) {
  const amount = Number(payee.balance);
  if (!/^[a-zA-Z0-9._-]{2,100}@[a-zA-Z0-9.-]{2,40}$/.test(payee.upi_id)
    || !/^EOS[a-f0-9]{32}$/i.test(payee.reference) || !Number.isFinite(amount) || amount < 0.01) return null;
  const params = {
    pa: payee.upi_id,
    pn: payee.payee_name,
    tr: payee.reference,
    tn: payee.invoice_number.slice(0, 45),
    am: amount.toFixed(2),
    cu: "INR",
  };
  return "upi://pay?" + Object.entries(params).map(([key, value]) => key + "=" + encodeURIComponent(value)).join("&");
}
