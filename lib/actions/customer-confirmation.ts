"use server";

import { randomBytes, randomInt } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import {
  confirmationCodeHash, confirmationCodeSchema, confirmationKinds, confirmationRoles, confirmationTokenHash,
  confirmationTokenSchema, customerDocumentOrigin, customerTokenSecret, type ConfirmationKind,
} from "@/lib/communications/customer-confirmation";
import { sendEmail } from "@/lib/communications/email";
import { createAdminClient } from "@/lib/supabase/admin";
import { recordHref } from "@/lib/workflow/subscriptions";

type FormResult = { message: string; ok?: boolean; confirmed?: boolean };

const destinationSchema = z.object({ email: z.string().email(), number: z.string() });

export async function sendCustomerConfirmationAction(
  target: { kind: ConfirmationKind; id: string },
): Promise<FormResult> {
  try {
    const actor = await getSessionContext();
    const parsed = z.object({ kind: z.enum(confirmationKinds), id: z.string().uuid() }).safeParse(target);
    if (!parsed.success || actor.dealerId || !confirmationRoles[parsed.data.kind].includes(actor.role)) {
      return { message: "This session cannot send a customer confirmation." };
    }
    const { kind, id } = parsed.data;
    const origin = customerDocumentOrigin();
    if (!origin || !customerTokenSecret()) return { message: "Customer confirmation email needs a configured document origin and signing key." };
    const token = randomBytes(32).toString("hex");
    const result = await createAdminClient().rpc("fs_begin_customer_confirmation", {
      p_company: actor.companyId, p_actor: actor.userId, p_kind: kind, p_id: id, p_token_hash: confirmationTokenHash(token),
    });
    if (result.error) return { message: result.error.message.startsWith("AP: ") ? result.error.message.slice(4) : "The confirmation could not be prepared." };
    const { email, number } = destinationSchema.parse(result.data);
    const subject = kind === "quote" ? "Review and accept your quotation" : "Confirm receipt of your delivery";
    const sent = await sendEmail({
      to: email,
      subject: `${subject} ${number}`,
      text: `${subject} ${number} at ${new URL(`/confirm/${token}`, origin).href}. The link expires after 48 hours. You can request a one-time code on the confirmation page.`,
    });
    if (!sent.success) return { message: "The mail provider did not confirm delivery of the link. Retry in one minute." };
    revalidatePath(recordHref(kind === "quote" ? "quote" : "dispatch", id));
    return { ok: true, message: "Confirmation link sent to the customer email on file." };
  } catch {
    return { message: "The confirmation email could not be verified. Refresh before trying again." };
  }
}

export async function requestCustomerCodeAction(token: string): Promise<FormResult> {
  const secret = customerTokenSecret();
  if (!secret || !confirmationTokenSchema.safeParse(token).success) return { message: "This confirmation link is unavailable." };
  try {
    const code = String(randomInt(0, 1000000)).padStart(6, "0");
    const result = await createAdminClient().rpc("fs_customer_confirmation", {
      p_command: "send_code", p_token_hash: confirmationTokenHash(token), p_code_hash: confirmationCodeHash(token, code, secret),
    });
    if (result.data?.state === "wait") return { message: "Wait a minute before requesting another code." };
    if (result.data?.state === "locked") return { message: "This link is locked. Ask for a new confirmation link." };
    if (result.error || result.data?.state !== "code_ready") return { message: "This confirmation link is unavailable." };
    const { email, number } = destinationSchema.parse(result.data);
    const sent = await sendEmail({ to: email, subject: `Confirmation code for ${number}`, text: `Your confirmation code is ${code}. It expires in 10 minutes.` });
    return sent.success ? { ok: true, message: "A code was sent to your registered email." }
      : { message: "The code could not be sent. Try again in one minute." };
  } catch {
    return { message: "The code could not be sent. Try again later." };
  }
}

export async function confirmCustomerAction(token: string, _previous: FormResult, data: FormData): Promise<FormResult> {
  const secret = customerTokenSecret();
  if (!secret || !confirmationTokenSchema.safeParse(token).success) return { message: "This confirmation link is unavailable." };
  const parsed = z.object({ code: confirmationCodeSchema, name: z.string().trim().min(2).max(100), consent: z.literal("on") })
    .safeParse({ code: data.get("code"), name: data.get("name"), consent: data.get("consent") });
  if (!parsed.success) return { message: "Enter your name and six-digit code and confirm the terms or receipt." };
  try {
    const result = await createAdminClient().rpc("fs_customer_confirmation", {
      p_command: "confirm", p_token_hash: confirmationTokenHash(token),
      p_code_hash: confirmationCodeHash(token, parsed.data.code, secret), p_name: parsed.data.name,
    });
    switch (result.data?.state) {
      case "confirmed":
        revalidatePath(`/confirm/${token}`);
        return { ok: true, confirmed: true, message: "Your confirmation was recorded." };
      case "wrong_code": return { message: "That code did not match." };
      case "code_expired": return { message: "Request a new code before confirming." };
      case "locked": return { message: "This link is locked. Ask for a new confirmation link." };
      case "changed": return { message: "The record changed. Ask for an updated confirmation link." };
      default: return { message: "Confirmation could not be recorded. Refresh to check its status." };
    }
  } catch {
    return { message: "Confirmation could not be verified. Refresh to check its status." };
  }
}
