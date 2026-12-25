import { PageHeader } from "@/components/layout/page-header";
import { LiveRefresh } from "@/components/modules/intelligence/live";
import { NotificationsClient } from "@/components/modules/notifications-client";
import Link from "next/link";
import { loadNotificationActions } from "@/lib/operations/notification-actions";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { tradeSay } from "@/lib/trade/server";
import { QueryErrorNotice } from "@/components/ui/query-error-notice";

export default async function NotificationsPage({ searchParams = Promise.resolve({}) }: { searchParams?: Promise<{ page?: string }> } = {}) {
  const context = await getSessionContext();
  const supabase = await createClient();
  const requested = Number((await searchParams).page ?? 1);
  const page = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, 100000) : 1;

  const base = "id, recipient_user_id, title, body, severity, resolved_at, is_read, created_at, notification_type, related_entity_type, related_entity_id, entity_reference, notification_read_receipts(user_id, read_at)";
  const inboxQuery = (levels: boolean) => {
    const query = supabase.from("notifications").select(levels ? `${base}, urgency, acknowledged_at` : base, { count: "exact" }).eq("company_id", context.companyId);
    // FS-86: a type the owner switched off is not shown.
    return (levels ? query.eq("suppressed", false) : query)
      .or(`recipient_user_id.eq.${context.userId},recipient_user_id.is.null`)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range((page - 1) * 10, page * 10 - 1);
  };
  // Until migration 20261129100000 is applied the urgency columns do not exist; the inbox then works as before.
  let result = await inboxQuery(true);
  if (result.error?.code === "42703") result = await inboxQuery(false);
  const { error, count } = result;
  const notifications = (result.data ?? []) as unknown as Array<{ id: string; recipient_user_id: string | null; title: string; body: string | null; severity: string; resolved_at: string | null; is_read: boolean;
    created_at: string; notification_type: string; related_entity_type: string | null; related_entity_id: string | null; entity_reference: string | null;
    notification_read_receipts: { user_id: string; read_at: string }[] | null; urgency?: string | null; acknowledged_at?: string | null }>;

  const actions = await loadNotificationActions(supabase, context, notifications ?? [], getBusinessDateBoundaries().today);

  // A dealer's own people read their system's notices in the language they chose there.
  const say = context.dealerId ? await tradeSay() : null;
  const inbox = (notifications ?? []).map((notification) => ({
    id: notification.id,
    title: say && notification.notification_type.startsWith("trade_") ? say(notification.title, notification.notification_type === "trade_task") : notification.title,
    body: say && notification.body && notification.notification_type.startsWith("trade_") ? say(notification.body, true) : notification.body,
    severity: notification.severity,
    createdAt: notification.created_at,
    urgency: notification.urgency ?? null,
    acknowledgedAt: notification.acknowledged_at ?? null,
    canAcknowledge: notification.urgency === "act_now" && !notification.resolved_at && !context.dealerId,
    action: actions[notification.id],
    isRead: notification.recipient_user_id
      ? notification.is_read
      : (notification.notification_read_receipts ?? []).some((receipt) => receipt.user_id === context.userId)
  }));

  return (
    <div className="space-y-6">
      {/* FS-36: refresh this screen when its records change. */}
      <div className="flex justify-end"><LiveRefresh name="notifications" tables={["notifications"]} /></div>
      <PageHeader 
        title="Notifications" 
        description="Your recent alerts and system messages."
        actions={!context.dealerId ? <div className="flex flex-wrap gap-2"><Link href="/notifications/preferences" className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold">My alert settings</Link><Link href="/notifications/deliveries" className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold">Deliveries</Link>{["owner", "admin"].includes(context.role) ? <Link href="/notifications/review" className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold">Review</Link> : null}<Link href="/notifications/following" className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold">Following</Link><Link href="/notifications/requests" className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold">Action requests</Link></div> : null}
      />
      <QueryErrorNotice messages={error ? [error.message] : []} />

      <NotificationsClient notifications={inbox} />
      {!error ? <nav aria-label="Notification pages" className="flex flex-wrap items-center gap-4 text-sm font-semibold">{page > 1 ? <Link href={`/notifications?page=${page - 1}`}>Previous page</Link> : null}<span>Page {page} · {count === null ? "Count unavailable" : `${count} messages`}</span>{count !== null && page * 10 < count ? <Link href={`/notifications?page=${page + 1}`}>Next page</Link> : null}</nav> : null}
    </div>
  );
}
