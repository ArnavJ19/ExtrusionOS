import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { manualTaskSchema, taskStatusSchema } from "@/lib/validations/enterprise-work";

const taskCreateSchema = manualTaskSchema.omit({ status: true, related_entity_type: true, related_entity_id: true })
  .extend({ requestId: z.string().guid().optional() });

const taskUpdateSchema = z.object({
  id: z.string().guid(),
  status: taskStatusSchema,
});

function taskError(error: { code?: string; message: string }) {
  const status = error.code === "42501" ? 403 : error.code === "23514" ? 409 :
    ["22007", "22008", "22023", "22P02", "23503"].includes(error.code ?? "") ? 400 : 500;
  return NextResponse.json({ error: status === 500 ? "Could not save the task." : error.message }, { status });
}

export async function POST(request: Request) {
  try {
    const context = await getSessionContext();
    if (!can(context.role, "create", "tasks")) return NextResponse.json({ error: "You do not have permission to create tasks." }, { status: 403 });
    
    const parsed = taskCreateSchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid task data" }, { status: 400 });

    const { requestId, ...record } = parsed.data;
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("create_manual_task", { p_request: requestId ?? randomUUID(), p_record: record });
    if (error) return taskError(error);
    return NextResponse.json({ task: data });
  } catch (error) {
    return NextResponse.json({ error: getErrorMessage(error, "Task creation failed") }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const context = await getSessionContext();
    if (!can(context.role, "update", "tasks")) return NextResponse.json({ error: "You do not have permission to update tasks." }, { status: 403 });
    const parsed = taskUpdateSchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid task update" }, { status: 400 });

    const supabase = await createClient();
    const { data, error } = await supabase.rpc("set_manual_task_status", { p_task: parsed.data.id, p_status: parsed.data.status });
    if (error) return taskError(error);
    return NextResponse.json({ task: data });
  } catch (error) {
    return NextResponse.json({ error: getErrorMessage(error, "Task update failed") }, { status: 500 });
  }
}
