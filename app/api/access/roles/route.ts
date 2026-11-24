import { NextResponse } from "next/server";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { getErrorMessage } from "@/lib/utils/errors";

export async function POST() {
  try {
    const context = await getSessionContext();
    if (!can(context.role, "create", "roles")) return NextResponse.json({ error: "You do not have permission to manage roles." }, { status: 403 });
    return NextResponse.json({ error: "Custom roles are not supported. Use the audited default-role workflow in Users & Roles." }, { status: 409 });
  } catch (error) {
    return NextResponse.json({ error: getErrorMessage(error, "Role creation failed") }, { status: 500 });
  }
}
