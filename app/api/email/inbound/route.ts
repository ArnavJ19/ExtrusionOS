import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { keepFile, type InboxFile } from "@/lib/trade/inbox";
import { MAX_INBOX_FILE, newMailText } from "@/lib/trade/inbox-files";
import { inboxDeps } from "@/lib/trade/inbox-server";

// Emails to a dealer's own address, handed over by the mail provider's inbound webhook. The caller proves itself with the header
// x-email-webhook-secret (INBOUND_EMAIL_SECRET); the address the mail was sent to decides the dealer, nothing inside the mail can.
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const MAX_BODY = 4_400_000;   // the platform takes no larger request
const address = z.string().trim().min(3).max(320);
const schema = z.object({
  messageId: z.string().trim().min(1).max(300), to: z.union([address, z.array(address).min(1).max(50)]), fromEmail: address, fromName: z.string().max(200).nullish(), subject: z.string().max(1000).nullish(), textBody: z.string().max(50_000).default(""), receivedAt: z.iso.datetime({ offset: true }).nullish(),
  /** True only when the provider checked SPF or DKIM for the sender's domain. Without it a yes to a paper is not taken from an email. */
  verified: z.boolean().default(false),
  attachments: z.array(z.object({ fileName: z.string().min(1).max(200), mimeType: z.string().max(200).default("application/octet-stream"), contentBase64: z.string().max(MAX_BODY) })).max(10).default([]),
});
const same = (given: string | null, wanted: string | undefined) => { if (!given || !wanted || wanted.length < 16) return false; const a = Buffer.from(given), b = Buffer.from(wanted); return a.length === b.length && timingSafeEqual(a, b); };
const bare = (value: string) => (value.match(/<([^<>]+)>\s*$/)?.[1] ?? value).trim().toLowerCase();

export async function POST(request: Request) {
  if (!same(request.headers.get("x-email-webhook-secret"), process.env.INBOUND_EMAIL_SECRET)) return NextResponse.json({ error: "Not authorised" }, { status: 401 });
  const raw = await request.text(); if (raw.length > MAX_BODY) return NextResponse.json({ error: "Too large" }, { status: 413 });
  let mail: z.infer<typeof schema>; try { mail = schema.parse(JSON.parse(raw)); } catch { return NextResponse.json({ error: "Not a readable email" }, { status: 400 }); }
  try {
    const deps = inboxDeps(createAdminClient()), files = mail.attachments.map(a => ({ name: a.fileName.trim() || "file", mime: a.mimeType.split(";")[0].trim().toLowerCase(), size: Math.floor(a.contentBase64.length * 0.75) }));
    let got: any = { known: false };
    for (const to of [mail.to].flat().map(bare)) { got = await deps.call("receive", { channel: "email", to, from: bare(mail.fromEmail), id: mail.messageId, thread: mail.messageId, name: mail.fromName, subject: mail.subject, body: newMailText(mail.textBody), at: mail.receivedAt, verified: mail.verified, files }); if (got.known) break; }
    if (!got.known) return NextResponse.json({ ok: true, ignored: "No dealer has this address" });
    // The content of the files exists only in this request. If storing one fails, the provider's next try finds it still waiting.
    const waiting = [...(got.files ?? [])] as InboxFile[]; let failed = 0;
    for (const a of mail.attachments) {
      const i = waiting.findIndex(w => w.name === (a.fileName.trim() || "file")); if (i < 0) continue; const [file] = waiting.splice(i, 1), bytes = new Uint8Array(Buffer.from(a.contentBase64, "base64"));
      try { if (bytes.length > MAX_INBOX_FILE) await deps.call("file", { id: file.id, status: "refused", note: "The file is larger than 15 MB." }); else await keepFile(deps, got.unit_id, file, bytes); } catch { failed++; }
    }
    return NextResponse.json({ ok: !failed, repeat: Boolean(got.repeat), failed }, { status: failed ? 503 : 200 });
  } catch { return NextResponse.json({ error: "Not stored. Send it again." }, { status: 503 }); }
}
