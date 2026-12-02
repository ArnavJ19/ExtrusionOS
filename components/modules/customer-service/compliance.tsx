import Link from "next/link";
import { formatDate } from "@/lib/utils/format";
import { type Certificate, type Obligation, serviceHref } from "@/lib/customer-service/models";
import { Field, field, fileHref, gridFields, Pagination, Panel, Pill, Row, SearchForm, serviceLink } from "./layout";
import { ServiceForm } from "./service-form";

export const renewalsPath = "/compliance/renewals";
export type ComplianceOwner = { id: string; full_name: string };

export function RenewalRegister({ rows, page, search }: { rows: Obligation[]; page: number; search: string }) {
  return <Panel title="Renewal calendar">
    <SearchForm path={renewalsPath} search={search} label="Obligation or certificate reference" />
    {rows.length ? <ul className="space-y-2">{rows.map(row => <Row key={row.id}>
      <div><Link className={serviceLink} href={serviceHref(renewalsPath, { id: row.id })}>{row.title}</Link>
        <p className="mt-1 text-slate-600">{row.owner_name} · {row.reference} · Version {row.version}</p>
        <p className="text-slate-600">Expires {formatDate(row.expires_on)} · {row.lead_days}-day lead</p>
        {row.last_reminder !== null && <p className="text-slate-600">Last reminder {row.last_reminder === 0 ? "at expiry" : `at the ${row.last_reminder}-day threshold`}</p>}
      </div>
      <Pill tone={row.days_remaining <= 0 ? "bad" : row.days_remaining <= 30 ? "warn" : "good"}>
        {row.days_remaining === 0 ? "Due today" : row.days_remaining < 0 ? `${Math.abs(row.days_remaining)} days overdue` : `${row.days_remaining} days remaining`}
      </Pill>
    </Row>)}</ul> : <p className="text-sm text-slate-600">No obligations match this view.</p>}
    <Pagination path={renewalsPath} page={page} next={rows.length === 10} filters={{ search }} />
  </Panel>;
}

export function CertificateHistory({ id, versions, page }: { id: string; versions: Certificate[]; page: number }) {
  return <Panel title="Certificate history">
    {versions.length ? <ul className="space-y-2">{versions.map(v => <Row key={v.version}>
      <div><span className="font-semibold">{v.reference} · Version {v.version}</span>
        <p className="mt-1 text-slate-600">Expires {formatDate(v.expires_on)}</p>
        <p className="text-slate-600">Recorded by {v.recorded_by} on {formatDate(v.recorded_at)}</p></div>
      <a className={serviceLink} href={fileHref({ source: "compliance", kind: "download", id, version: v.version })}>Download certificate</a>
    </Row>)}</ul> : <p className="text-sm text-slate-600">No certificate versions on this page.</p>}
    <Pagination path={renewalsPath} page={page} next={versions.length === 10} filters={{ id }} />
  </Panel>;
}

export function CertificateForm({ id, owners, current }: { id: string; owners: ComplianceOwner[]; current?: Obligation }) {
  return <Panel title={current ? "Record renewed certificate" : "Add a compliance obligation"}
    description="Renewal alerts use the owner’s lead time and the 60, 30 and 7 day thresholds.">
    <ServiceForm action="compliance.save" label={current ? "Save new certificate version" : "Create obligation"}
      hidden={{ id, version: current?.version ?? 0 }} multipart>
      <div className={gridFields}>
        <Field label="Obligation"><input className={field} name="title" required maxLength={160} defaultValue={current?.title ?? ""} /></Field>
        <Field label="Accountable owner"><select className={field} name="owner" required defaultValue={current?.owner_id ?? ""}>
          <option value="" disabled>Select a staff owner</option>{owners.map(o => <option key={o.id} value={o.id}>{o.full_name}</option>)}
        </select></Field>
        <Field label="Certificate reference"><input className={field} name="reference" required maxLength={120} /></Field>
        <Field label="Expiry date"><input className={field} name="expires_on" type="date" required /></Field>
        <Field label="Reminder lead time (days)"><input className={field} name="lead_days" type="number" min="1" max="365" defaultValue={current?.lead_days ?? 60} required /></Field>
        <Field label="Certificate (up to 4 MB)"><input className={field} name="upload" type="file"
          accept="application/pdf,image/png,image/jpeg,image/webp" required /></Field>
      </div>
    </ServiceForm>
  </Panel>;
}
