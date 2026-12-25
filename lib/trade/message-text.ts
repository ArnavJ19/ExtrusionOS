/** What each message says and holds, for the person who creates the templates in the WhatsApp account. */
export const MESSAGE_KINDS: Record<string, { label: string; when: string; body: string; pdf: boolean }> = {
  quote: { label: "Quotation or proforma", when: "When it is approved", body: "Dear {{1}}, please find {{2}} for {{3}} attached. Regards, {{4}}", pdf: true },
  order: { label: "Order confirmation", when: "When the order is confirmed", body: "Dear {{1}}, we have confirmed {{2}} for {{3}}. The details are attached. Regards, {{4}}", pdf: true },
  ready: { label: "Order is ready", when: "When everything of an order is picked", body: "Dear {{1}}, {{2}} is ready at {{3}}. Please bring this message when you come. Regards, {{4}}", pdf: false },
  invoice: { label: "Bill", when: "When the bill is posted", body: "Dear {{1}}, thank you for your purchase. {{2}} for {{3}} is attached. Regards, {{4}}", pdf: true },
  payment: { label: "Payment receipt", when: "When a payment is recorded after the bill", body: "Dear {{1}}, we received {{2}} against {{3}}. Thank you. Regards, {{4}}", pdf: false },
  reminder: { label: "Payment reminder", when: "While a bill is overdue, between 10 am and 7 pm", body: "Dear {{1}}, a gentle reminder: {{2}} has {{3}} due. Please ignore this if you have paid. Regards, {{4}}", pdf: false },
  followup: { label: "Reminder of an enquiry", when: "When a customer has not answered the AI for more than 24 hours", body: "Dear {{1}}, a gentle reminder about {{2}}, {{3}}. Reply here if you have a question, or STOP for no more messages. Regards, {{4}}", pdf: false },
};
/** Answers in a conversation are written freely and need no template. */
export const messageKind = (k: string) => MESSAGE_KINDS[k]?.label ?? ({ reply: "Answer", ask: "Question", confirm: "Request to confirm" } as Record<string, string>)[k] ?? k;
/** The steps of the AI, in words. */
export const SALES_STEPS: Record<string, string> = { read: "The AI read the message", lines: "Lines checked", asked: "Question to the customer", paper: "Proforma ready", price_approval: "A price needs approval", accepted: "The customer agreed", order: "Order made", order_failed: "The order could not be made", closed: "The customer said no", follow_up: "Reminder", person: "Given to a person", staff_needed: "Waits for a step of the staff", approved: "Approved by a person", discarded: "Not approved", failed: "A step failed" };
export const SALES_STATES: Record<string, string> = { not_allowed: "Not allowed", off: "Off", stopped: "Stopped", simulation: "Trial: nothing is sent", supervised: "A person approves each message", autonomous: "Works by itself" };
export const MESSAGE_STATES: Record<string, string> = { queued: "Waiting to be sent", sending: "Being sent", sent: "Sent", delivered: "Delivered", read: "Read", failed: "Not delivered", unsure: "Not certain", held: "Waits for approval", simulated: "Trial, not sent", cancelled: "Stopped" };

type Ready = { customer: string; doc_no: string; site: string; dealer: string; lines: { sku: string; length_mm: number | null; qty: number; uom: string }[] };
/** The prepared "your order is ready" message a person sends from their own WhatsApp, in both languages. No price is in it. */
export function readyText(o: Ready): string {
  const n = (x: number) => Number(x).toLocaleString("en-IN", { maximumFractionDigits: 3 });
  return [`Namaste ${o.customer} ji,`, `Your order ${o.doc_no} is ready at ${o.dealer}, ${o.site}.`, `आपका ऑर्डर ${o.doc_no} ${o.dealer}, ${o.site} पर तैयार है।`, ...o.lines.filter(l => Number(l.qty) > 0).map(l => `• ${l.sku} × ${n(l.qty)} ${l.length_mm ? `pcs (${n(l.length_mm / 1000)} m)` : l.uom}`), `Please bring this message when you come. - ${o.dealer}`].join("\n");
}
/** Straight to the customer when the number is known, otherwise WhatsApp asks which chat. */
export const whatsAppLink = (phone: string | null | undefined, text: string) => `https://wa.me/${phone ?? ""}?text=${encodeURIComponent(text)}`;
