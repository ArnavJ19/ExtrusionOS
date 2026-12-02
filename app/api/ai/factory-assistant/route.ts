import { NextResponse } from "next/server";
import { getSessionContext } from "@/lib/auth";
import { canUseFactoryRequest } from "@/lib/ai/factory-assistant";
import { factoryAssistantEnabled, factorySubmissionSchema, generateFactoryProposal } from "@/lib/ai/factory-assistant-server";
import { createClient } from "@/lib/supabase/server";

const bodyLimit = 2_800_000;

async function boundedJson(request: Request) {
  if (Number(request.headers.get("content-length")) > bodyLimit) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > bodyLimit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

export async function POST(request: Request) {
  const actor = await getSessionContext().catch(() => null);
  if (!actor) return NextResponse.json({ error: "Sign in to use the factory assistant." }, { status: 401 });
  const db = await createClient();
  if (!await factoryAssistantEnabled(db, actor)) return NextResponse.json({ error: "The factory assistant is unavailable." }, { status: 403 });
  const body = await boundedJson(request).catch(() => null);
  const parsed = factorySubmissionSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Check the details and use an image under 2 MB." }, { status: 400 });
  if (!canUseFactoryRequest(actor.role, parsed.data.command)) return NextResponse.json({ error: "This request is unavailable to your role." }, { status: 403 });
  try {
    const { status, ...result } = await generateFactoryProposal(db, actor, parsed.data);
    return NextResponse.json(result, { status, headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "The proposal could not be logged. Check the assistant service and try again." }, { status: 503 });
  }
}
