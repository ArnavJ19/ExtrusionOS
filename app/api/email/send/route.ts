import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { sendEmailWithResend } from "@/lib/communications/email";
import { getErrorMessage } from "@/lib/utils/errors";

const emailSchema = z.object({
  to: z.string().email(),
  subject: z.string().min(1),
  text: z.string().min(1),
  html: z.string().optional()
});

const digest = (value: string) => createHash("sha256").update(value).digest();
const sameSecret = (supplied: string, expected: string) => timingSafeEqual(digest(supplied), digest(expected));

/**
 * Server-to-server only: the target of EMAIL_WEBHOOK_URL. A staff session is not accepted, because this route takes any
 * recipient and any text. Staff send email through the statement, confirmation and invitation actions, which fix both.
 */
export async function POST(request: Request) {
  try {
    const webhookSecret = process.env.EMAIL_WEBHOOK_SECRET;
    const suppliedSecret = request.headers.get("x-email-webhook-secret");
    if (!webhookSecret || !suppliedSecret || !sameSecret(suppliedSecret, webhookSecret)) {
      return NextResponse.json({ error: "Unauthorized email webhook request" }, { status: 401 });
    }

    const parsed = emailSchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid email payload" }, { status: 400 });

    const result = await sendEmailWithResend(parsed.data);
    if (!result.success) return NextResponse.json({ error: result.error }, { status: 502 });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ error: getErrorMessage(error, "Email send failed") }, { status: 500 });
  }
}
