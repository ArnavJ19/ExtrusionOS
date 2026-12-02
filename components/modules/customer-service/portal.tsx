import Link from "next/link";
import { FileText, Truck } from "lucide-react";
import { formatDate } from "@/lib/utils/format";
import { displayStatus, localNumber, rupees, type OrderCard, type PortalTracking, type Statement } from "@/lib/customer-service/models";
import { Field, field, fileHref, gridFields, Pagination, Panel, Pill, Row, serviceLink, table } from "./layout";
import { ServiceForm } from "./service-form";
import { TrackingRefresh } from "./tracking-refresh";

export const portalPath = "/portal/self-service";

export function CustomerOrderList({ orders }: { orders: OrderCard[] }) {
  return <ul className="space-y-2">{orders.map(order => <Row key={order.id}>
    <div><Link className={serviceLink} href={`${portalPath}/orders/${order.id}`}>{order.order_number}</Link>
      <p className="mt-1 text-slate-600">Expected dispatch {formatDate(order.expected_dispatch_date)}</p></div>
    <Pill>{displayStatus(order.stage)}</Pill>
  </Row>)}</ul>;
}

export function CustomerTracking({ tracking: o }: { tracking: PortalTracking }) {
  return <div className="space-y-5">
    <div className="grid items-start gap-5 lg:grid-cols-[1.35fr_1fr]">
      <Panel title="Order progress">
        <div className="flex flex-wrap items-center gap-3"><Pill tone="good">{displayStatus(o.stage)}</Pill>
          <span className="text-sm text-slate-600">Expected dispatch <strong className="text-slate-900">{formatDate(o.expected_dispatch_date)}</strong></span>
          <TrackingRefresh />
        </div>
        {o.milestones.length ? <ol className="space-y-3 border-l border-slate-200 pl-4 text-sm">
          {o.milestones.map(m => <li key={m.id} className="flex flex-wrap justify-between gap-2">
            <span className="font-semibold capitalize">{displayStatus(m.stage)}</span><time dateTime={m.changed_at}>{formatDate(m.changed_at)}</time>
          </li>)}
        </ol> : <p className="text-sm text-slate-600">Stage history will appear as the order progresses.</p>}
      </Panel>
      <Panel title="Documents">
        <ul className="space-y-2">
          <Row><a className={serviceLink} href={`/api/portal/orders/${o.id}/summary`}>Order summary</a><FileText aria-hidden className="h-4 w-4" /></Row>
          {o.documents.map(d => <Row key={d.id}>
            <a className={serviceLink} href={fileHref({ source: "customer", kind: d.kind, order: o.id, id: d.id })}>{d.label}</a>
            <FileText aria-hidden className="h-4 w-4" />
          </Row>)}
        </ul>
      </Panel>
    </div>
    <Panel title="Shipments">
      {o.shipments.length ? <ul className="space-y-2">{o.shipments.map(s => <Row key={s.id}>
        <div className="flex items-start gap-3"><Truck className="mt-1 h-4 w-4 text-slate-500" aria-hidden /><div>
          <p className="font-semibold">{s.dispatch_number ?? "Dispatch"}</p>
          <p className="mt-1 text-slate-600">{formatDate(s.departed_at)} · {localNumber(s.weight_kg, 3)} kg</p>
        </div></div><Pill>{displayStatus(s.delivery_status)}</Pill>
      </Row>)}</ul> : <p className="text-sm text-slate-600">Your released shipments will appear here.</p>}
    </Panel>
    <Panel title="Drawing and shade approvals">
      {o.approvals.length ? <div className={gridFields}>{o.approvals.map(a => <article key={a.id} className="space-y-3 rounded-lg border border-slate-200 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div><h3 className="font-semibold">{a.label}</h3><p className="mt-1 text-sm capitalize text-slate-600">{a.kind} · Revision {a.revision}</p></div>
          <Pill tone={a.decision === "approved" ? "good" : "warn"}>{a.decision ? displayStatus(a.decision) : "Awaiting decision"}</Pill>
        </div>
        <a className={serviceLink} href={fileHref({ source: "customer", kind: "approval", order: o.id, id: a.id })}>Download {a.kind}</a>
        {a.decision ? <p className="text-sm text-slate-600">{formatDate(a.decided_at)}{a.decision_note && ` · ${a.decision_note}`}</p> :
          o.can_respond && <ServiceForm action="customer.decide" label="Record decision" hidden={{ order_id: o.id, id: a.id }}>
            <Field label="Decision"><select className={field} name="decision" required defaultValue="">
              <option value="" disabled>Select a decision</option><option value="approved">Approve</option><option value="changes_requested">Request changes</option>
            </select></Field>
            <Field label="Comments"><textarea className={field} name="text" rows={2} maxLength={1000} placeholder="Add a reason if requesting changes" /></Field>
          </ServiceForm>}
      </article>)}</div> : <p className="text-sm text-slate-600">Published drawings and shade samples will appear here.</p>}
    </Panel>
    {o.can_respond && <div className={gridFields}>
      <Panel title="Order again" description="Sales will review current pricing and availability using this order as the reference.">
        <ServiceForm action="customer.reorder" label="Request reorder" hidden={{ order_id: o.id }}>
          <Field label="Changes for this order"><textarea className={field} name="text" rows={3} maxLength={1000} /></Field>
        </ServiceForm>
      </Panel>
      <Panel title="Report a quality issue" description="Quality will open an NCR from your report.">
        <ServiceForm action="customer.complaint" label="Submit complaint" hidden={{ order_id: o.id }} multipart>
          <Field label="What happened?"><textarea className={field} name="text" rows={3} minLength={8} maxLength={2000} required /></Field>
          <Field label="Photos (up to 3, 4 MB total)"><input className={field} name="upload" type="file" multiple accept="image/png,image/jpeg,image/webp" /></Field>
        </ServiceForm>
      </Panel>
    </div>}
    {o.requests.length > 0 && <Panel title="Recent requests"><ul className="space-y-2">{o.requests.map(item => <Row key={item.id}>
      <span className="break-all font-medium">{item.reference}</span><Pill>{displayStatus(item.status ?? "submitted")}</Pill>
    </Row>)}</ul></Panel>}
  </div>;
}

export function AccountStatement({ statement, page, source }: { statement: Statement; page: number; source: "customer" | "dealer" }) {
  const path = source === "customer" ? `${portalPath}/account` : "/portal/dealer/account";
  return <Panel title="Issued invoices">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="text-sm font-semibold text-slate-600">Total outstanding</p>
        <p className="text-2xl font-bold tabular-nums">{rupees(statement.outstanding)}</p></div>
      {statement.total <= 2000 && <a className={serviceLink} href={fileHref({ source, kind: "statement" })}>Download statement (CSV)</a>}
    </div>
    {statement.total > 2000 && <form action="/api/service-files" method="get" className="flex flex-wrap items-end gap-3">
      <input name="source" type="hidden" value={source} /><input name="kind" type="hidden" value="statement" />
      <Field label="From invoice date"><input type="date" name="from" className={field} required /></Field>
      <Field label="To invoice date"><input type="date" name="to" className={field} required /></Field>
      <button className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold">Download date range (CSV)</button>
    </form>}
    {statement.rows.length ? <div className="overflow-x-auto"><table className={table}><thead><tr>
      {["Invoice", "Issued", "Due", "Amount", "Outstanding", "Documents"].map(heading => <th key={heading} scope="col">{heading}</th>)}
    </tr></thead><tbody>{statement.rows.map(i => <tr key={i.id}>
      <td className="font-semibold">{i.invoice_number}<span className="block text-xs capitalize text-slate-500">{displayStatus(i.status)}</span></td>
      <td>{formatDate(i.invoice_date)}</td><td>{formatDate(i.due_date)}</td><td className="whitespace-nowrap">{rupees(i.grand_total)}</td>
      <td className="whitespace-nowrap">{rupees(i.balance_due)}</td><td><div className="flex flex-wrap gap-3">
        {i.pdf_available && <a className={serviceLink} href={fileHref({ source, kind: "invoice", id: i.id })}>Invoice PDF</a>}
        {source === "customer" && i.pay_available && <a className={serviceLink} href={fileHref({ source, kind: "pay", id: i.id })}>Pay balance</a>}
        {!i.pdf_available && <span className="text-slate-500">Ask for issued copy</span>}
      </div></td>
    </tr>)}</tbody></table></div> : <p className="text-sm text-slate-600">No issued invoices on this page.</p>}
    <Pagination path={path} page={page} next={page * 10 < statement.total} />
  </Panel>;
}
