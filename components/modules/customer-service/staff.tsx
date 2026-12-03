import Link from "next/link";
import { formatDate } from "@/lib/utils/format";
import { accountRoles, displayStatus, integrationRoles, publicationKinds, qualityRoles, rupees, salesRoles, webhookEvents,
  type Integrations, type StaffOrder } from "@/lib/customer-service/models";
import { Field, field, fileHref, gridFields, Panel, Pill, Row, serviceLink } from "./layout";
import { ServiceForm } from "./service-form";

const fileTypes = {
  drawing: "Profile drawing", shade: "Shade sample", test_certificate: "Test certificate",
  issued_invoice: "Original issued invoice", packing_list: "Issued packing list"
} satisfies Record<typeof publicationKinds[number], string>;

export function StaffOrderService({ order, role }: { order: StaffOrder; role: string }) {
  const kinds = publicationKinds.filter(kind => integrationRoles.includes(role)
    || (salesRoles.includes(role) && ["drawing", "shade", "packing_list"].includes(kind))
    || (qualityRoles.includes(role) && ["drawing", "shade", "test_certificate"].includes(kind))
    || (accountRoles.includes(role) && kind === "issued_invoice"));
  return <div className="space-y-5">
    <Panel title={`Customer files · ${order.order_number}`}>
      <Link className={serviceLink} href={`/orders/${order.id}`}>Open sales order</Link>
      {order.files.length ? <ul className="space-y-2">{order.files.map(f => <Row key={f.id}>
        <div><p className="font-semibold">{f.label}</p>
          <p className="mt-1 text-slate-600">{fileTypes[f.kind]} · Revision {f.revision}</p>
          {f.decision_by && <p className="mt-1">{f.decision_by} · {formatDate(f.decided_at)}{f.decision_note && ` · ${f.decision_note}`}</p>}</div>
        <Pill tone={f.decision === "approved" ? "good" : "neutral"}>
          {f.decision ? displayStatus(f.decision) : ["drawing", "shade"].includes(f.kind) ? "Awaiting decision" : "Published"}
        </Pill>
      </Row>)}</ul> : <p className="text-sm text-slate-600">No files published for this order.</p>}
      {kinds.length > 0 && <details className="rounded-lg border border-slate-200 p-3">
        <summary className="cursor-pointer font-semibold">Publish a customer file</summary>
        <div className="mt-4"><ServiceForm action="staff.publish" label="Publish file" hidden={{ order_id: order.id }} multipart>
          <div className={gridFields}>
            <Field label="File type"><select name="kind" className={field} required defaultValue="">
              <option value="" disabled>Choose a type</option>{kinds.map(k => <option key={k} value={k}>{fileTypes[k]}</option>)}
            </select></Field>
            <Field label="Customer-facing title"><input name="label" className={field} required maxLength={160} /></Field>
          </div>
          <Field label="Approved file (up to 4 MB)"><input name="upload" type="file" className={field}
            required accept="application/pdf,image/png,image/jpeg,image/webp" /></Field>
        </ServiceForm></div>
      </details>}
    </Panel>
    <div className="grid items-start gap-5 xl:grid-cols-2">
      <Panel title="Quality complaints">
        {order.ncrs.length ? <ul className="space-y-3">{order.ncrs.map(n => <Row key={n.id}>
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2"><strong>{n.ticket_number}</strong>
              <Pill tone={n.closed_at ? "good" : "warn"}>{n.closed_at ? "Closed" : "Open NCR"}</Pill></div>
            <p>{n.description}</p>
            {n.closure_note && <p className="text-slate-600">{n.closure_note}</p>}
            {!accountRoles.includes(role) || integrationRoles.includes(role) ? <div className="flex flex-wrap gap-3">
              {Array.from({ length: n.photo_count }, (_, index) => <a key={index} className={serviceLink}
                href={fileHref({ source: "staff", kind: "photo", order: order.id, id: n.id, index: index + 1 })}>Photo {index + 1}</a>)}
            </div> : null}
            {qualityRoles.includes(role) && !n.closed_at && <ServiceForm action="staff.ncr.close" label="Close NCR" secondary
              hidden={{ order_id: order.id, id: n.id }}>
              <Field label="Closure finding"><textarea className={field} name="label" minLength={8} maxLength={160} required rows={2} /></Field>
            </ServiceForm>}
          </div>
        </Row>)}</ul> : <p className="text-sm text-slate-600">No complaints reported for this order.</p>}
      </Panel>
      <Panel title="Reorder requests">
        {order.reorders.length ? <ul className="space-y-3">{order.reorders.map(reorder => <Row key={reorder.id}>
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap gap-2"><strong className="break-all">{reorder.request_number}</strong><Pill>{displayStatus(reorder.status)}</Pill></div>
            <p>{reorder.description}</p>
            {!!reorder.reorder_lines?.length && <ul className="space-y-1 rounded-lg bg-slate-50 p-3 text-slate-700">
              {reorder.reorder_lines.map(line => <li key={line.id}>
                {line.profile_code ?? line.description ?? "Profile"}{line.kg !== null ? ` · ${line.kg} kg` : ""}
                {line.pieces !== null ? ` · ${line.pieces} pieces` : ""}
              </li>)}
            </ul>}
            {integrationRoles.includes(role) && order.quote_id && <Link className={serviceLink}
              href={`/quotes/new?repeat_from=${order.quote_id}`}>Prepare repeat quotation</Link>}
            {salesRoles.includes(role) && ["submitted", "under_review"].includes(reorder.status) &&
              <ServiceForm action="staff.reorder.review" label="Save review status" secondary hidden={{ order_id: order.id, id: reorder.id }}>
                <Field label="Review status"><select className={field} name="kind">
                  <option value="under_review">Under review</option><option value="closed">Closed</option>
                </select></Field>
              </ServiceForm>}
          </div>
        </Row>)}</ul> : <p className="text-sm text-slate-600">No reorders requested for this order.</p>}
      </Panel>
    </div>
    {accountRoles.includes(role) && <Panel title="Payment links" description="Issue a provider payment link for the exact outstanding amount and its provider expiry.">
      {order.invoices.length ? <ul className="space-y-3">{order.invoices.map(i => <li key={i.id} className="space-y-3 rounded-lg border border-slate-200 p-3">
        <p className="text-sm font-semibold">{i.invoice_number} · {rupees(i.balance_due)} outstanding</p>
        {i.expires_at && <p className="text-sm text-slate-600">Last recorded link expires {formatDate(i.expires_at)}</p>}
        <ServiceForm action="staff.pay.save" label="Issue payment link" secondary hidden={{ id: i.id, order_id: order.id }}>
          <div className="grid gap-3 md:grid-cols-3">
            <Field label="Provider checkout URL"><input className={field} type="url" name="url" maxLength={1500} required /></Field>
            <Field label="Amount (INR)"><input className={field} type="number" name="amount" min="0.01" step="0.01" defaultValue={i.balance_due} required /></Field>
            <Field label="Provider expiry (IST)"><input className={field} name="expiry" type="date" required /></Field>
          </div>
        </ServiceForm>
      </li>)}</ul> : <p className="text-sm text-slate-600">No issued invoices with an amount due.</p>}
    </Panel>}
  </div>;
}

export function CustomerIntegrations({ record, customer, destinations }: { record: Integrations; customer: string; destinations: string[] }) {
  return <div className="space-y-5">
    <div className="grid items-start gap-5 xl:grid-cols-2">
      <Panel title="Read-only customer API">
        <p className="text-sm text-slate-600">The key grants access to this customer’s orders, released dispatches and documents.</p>
        <ServiceForm action="integration.key.create" label="Create API key" hidden={{ customer }}>
          <div className={gridFields}>
            <Field label="Key label"><input className={field} name="label" required maxLength={80} /></Field>
            <Field label="Requests per minute"><input className={field} name="limit" type="number" min="1" max="600" defaultValue={60} required /></Field>
            <Field label="Expiry date (IST)"><input className={field} name="expiry" type="date" required /></Field>
          </div>
        </ServiceForm>
        <ul className="space-y-2">{record.keys.map(key => <Row key={key.id}>
          <div><p className="font-semibold">{key.label}</p><p className="mt-1 text-slate-600">{key.key_prefix}… · {key.per_minute}/min · Expires {formatDate(key.expires_at)}</p></div>
          {key.revoked_at ? <Pill>Revoked</Pill> : <ServiceForm action="integration.key.revoke" label="Revoke key" secondary hidden={{ customer, id: key.id }} />}
        </Row>)}</ul>
      </Panel>
      <Panel title="Outbound webhooks">
        {destinations.length ? <ServiceForm action="integration.webhook.subscribe" label="Subscribe destination" hidden={{ customer }}>
          <Field label="Customer destination"><select className={field} required name="destination" defaultValue="">
            <option value="" disabled>Select a destination</option>{destinations.map(d => <option key={d}>{d}</option>)}
          </select></Field>
          <fieldset className="space-y-2 text-sm"><legend className="font-semibold">Events</legend>
            {webhookEvents.map(event => <label key={event} className="flex items-center gap-2">
              <input type="checkbox" name="events" value={event} defaultChecked /> {event === "dispatch.released" ? "Dispatch released" : "Invoice issued"}
            </label>)}
          </fieldset>
        </ServiceForm> : <p className="text-sm text-slate-600">No HTTPS destination has been configured for this customer.</p>}
        <ul className="space-y-2">{record.subscriptions.map(s => <Row key={s.id}>
          <div><p className="font-semibold">{s.destination}</p><p className="mt-1 text-slate-600">{s.events.join(" · ")}</p></div>
          {s.revoked_at ? <Pill>Revoked</Pill> :
            <ServiceForm action="integration.webhook.revoke" label="Revoke subscription" secondary hidden={{ customer, id: s.id }} />}
        </Row>)}</ul>
      </Panel>
    </div>
    <div className="grid items-start gap-5 xl:grid-cols-2">
      <Panel title="Recent API access">
        {record.access.length ? <ul className="space-y-2">{record.access.map(a => <Row key={a.id}>
          <div><p className="font-semibold">{a.label} · {a.resource}</p><p className="text-slate-600">{formatDate(a.accessed_at)}</p></div>
          <Pill tone={a.status === 200 ? "good" : "warn"}>{a.status}</Pill>
        </Row>)}</ul> : <p className="text-sm text-slate-600">No authenticated API requests recorded.</p>}
      </Panel>
      <Panel title="Recent webhook deliveries">
        {record.deliveries.length ? <ul className="space-y-2">{record.deliveries.map(d => <Row key={d.id}>
          <div><p className="font-semibold">{d.event}</p><p className="mt-1 text-slate-600">{d.attempts} attempts{d.last_result ? ` · ${displayStatus(d.last_result)}` : ""}</p></div>
          <Pill tone={d.status === "delivered" ? "good" : d.status === "failed" ? "bad" : "neutral"}>{d.status}</Pill>
        </Row>)}</ul> : <p className="text-sm text-slate-600">No deliveries recorded for this customer.</p>}
      </Panel>
    </div>
  </div>;
}
