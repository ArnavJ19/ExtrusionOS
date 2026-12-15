import Link from "next/link";
import { AttentionPanel } from "@/components/modules/workspaces/attention-panel";
import { workspaceAction } from "@/lib/actions/workspaces";
import { WORKSPACE_BY_KEY, attentionSchema, mineSchema } from "@/lib/workspaces/catalog";

/** Phase 13 §40: the home page opens with this person's workspace — the next action and the six counts. Renders nothing when unavailable. */
export async function HomeWorkspace() {
  const mine = await workspaceAction({ command: "mine" });
  const key = mine.success ? mineSchema.safeParse(mine.data).data?.default : null;
  if (!key) return null;
  const result = await workspaceAction({ command: "attention", workspace: key });
  const data = result.success ? attentionSchema.safeParse(result.data).data : undefined;
  if (!data) return null;
  return <section aria-labelledby="home-ws" className="space-y-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 id="home-ws" className="text-lg font-bold">{WORKSPACE_BY_KEY[key].label} workspace</h2>
      <Link href={`/workspace/${key}`} className="text-sm font-bold underline">Open workspace</Link>
    </div>
    <AttentionPanel data={data} compact />
  </section>;
}
