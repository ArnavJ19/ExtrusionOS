import Link from "next/link";
import { formatDate } from "@/lib/utils/format";
import { currencies, displayStatus, exportDocumentKinds, exportPaymentStatuses, exportStatuses, incoterms, localNumber,
  serviceHref, shippingModes, type CommercialOptions, type ExportOrder, type TenderLink } from "@/lib/customer-service/models";
import { Field, field, fileHref, gridFields, Pagination, Panel, Pill, Row, SearchForm, serviceLink } from "./layout";
import { ServiceForm } from "./service-form";

export const exportPath = "/exports/register";
export const tenderPath = "/tenders/links";

function Lineage({ quote, order, options }: { quote?: string | null; order?: string | null; options: CommercialOptions }) {
  return <div className={gridFields}>
    <Field label="Quotation"><select className={field} name="quote" defaultValue={quote ?? ""}>
      <option value="">Choose a quotation</option>{options.quotes.map(q => <option key={q.id} value={q.id}>{q.quote_number}</option>)}
    </select></Field>
    <Field label="Sales order"><select className={field} name="order" defaultValue={order ?? ""}>
      <option value="">Choose a sales order</option>{options.orders.map(o => <option key={o.id} value={o.id}>{o.order_number}</option>)}
    </select></Field>
  </div>;
}

function OrderLinks({ quote, quoteNumber, order, orderNumber }: {
  quote: string | null; quoteNumber: string | null; order: string | null; orderNumber: string | null;
}) {
  return <div className="flex flex-wrap gap-3 text-sm">
    {quote && <Link className={serviceLink} href={`/quotes/${quote}`}>{quoteNumber}</Link>}
    {order && <Link className={serviceLink} href={`/orders/${order}`}>{orderNumber}</Link>}
    {!quote && !order && <span className="text-slate-600">Commercial link pending</span>}
  </div>;
}

export function TenderRegister({ rows, page, search, order, quote }: {
  rows: TenderLink[]; page: number; search: string; order?: string; quote?: string;
}) {
  return <Panel title="Tender lineage">
    <SearchForm path={tenderPath} search={search} filters={{ order, quote }} label="Tender number or title" />
    <ul className="space-y-2">{rows.map(t => <Row key={t.id}>
      <div className="space-y-2"><Link className={serviceLink} href={serviceHref(tenderPath, { id: t.id })}>{t.tender_number} · {t.tender_title}</Link>
        <p className="text-slate-600">{t.issuing_authority} · Due {formatDate(t.submission_deadline)}</p>
        <OrderLinks quote={t.quote_id} quoteNumber={t.quote_number} order={t.converted_order_id} orderNumber={t.order_number} />
      </div>
      <Pill tone={t.link_needs_review ? "warn" : "neutral"}>{t.link_needs_review ? "Link needs review" : displayStatus(t.status)}</Pill>
    </Row>)}</ul>
    {rows.length === 0 && <p className="text-sm text-slate-600">No tenders match this selection.</p>}
    <Pagination path={tenderPath} page={page} next={rows.length === 10} filters={{ order, quote, search }} />
  </Panel>;
}

export function TenderEditor({ record, options }: { record: TenderLink; options: CommercialOptions }) {
  return <Panel title={`Link ${record.tender_number} to commercial records`}
    description="Selecting a sales order carries its source quotation. A separately selected quotation must match that source.">
    <ServiceForm action="tender.link" label="Save tender links" hidden={{ id: record.id }}>
      <Lineage quote={record.quote_id} order={record.converted_order_id} options={options} />
    </ServiceForm>
    <OrderLinks quote={record.quote_id} quoteNumber={record.quote_number} order={record.converted_order_id} orderNumber={record.order_number} />
  </Panel>;
}

export function ExportRegister({ rows, page, search, order, quote }: {
  rows: ExportOrder[]; page: number; search: string; order?: string; quote?: string;
}) {
  return <Panel title="Export orders">
    <SearchForm path={exportPath} search={search} filters={{ order, quote }} label="Customer, country or order number" />
    <ul className="space-y-2">{rows.map(e => <Row key={e.id}>
      <div className="space-y-2"><Link className={serviceLink} href={serviceHref(exportPath, { id: e.id })}>
        {e.export_customer_name} · {e.destination_country}
      </Link>
        <p className="text-slate-600 capitalize">{e.shipment_mode} · {e.incoterm} · {e.currency} {localNumber(e.total_value)}</p>
        <p className="text-slate-600">Expected ship date {formatDate(e.estimated_ship_date)} · {e.documents.filter(d => d.status === "verified").length} verified documents</p>
        <OrderLinks quote={e.quote_id} quoteNumber={e.quote_number} order={e.order_id} orderNumber={e.order_number} />
      </div><Pill tone={e.link_needs_review ? "warn" : "neutral"}>{e.link_needs_review ? "Link needs review" : displayStatus(e.status)}</Pill>
    </Row>)}</ul>
    {rows.length === 0 && <p className="text-sm text-slate-600">No export orders match this selection.</p>}
    <Pagination path={exportPath} page={page} next={rows.length === 10} filters={{ order, quote, search }} />
  </Panel>;
}

function SelectField({ name, label, values, value }: { name: string; label: string; values: readonly string[]; value?: string | null }) {
  return <Field label={label}><select name={name} className={field} defaultValue={value ?? values[0]}>
    {values.map(item => <option key={item} value={item}>{displayStatus(item)}</option>)}
  </select></Field>;
}

export function ExportEditor({ record, options, order, quote, canVerify }: {
  record?: ExportOrder; options: CommercialOptions; order?: string; quote?: string; canVerify?: boolean;
}) {
  return <div className="space-y-5">
    {record && <Panel title="Export documents">
      <OrderLinks quote={record.quote_id} quoteNumber={record.quote_number} order={record.order_id} orderNumber={record.order_number} />
      {record.documents.length ? <ul className="space-y-2">{record.documents.map(doc => <Row key={doc.id}>
        <div className="space-y-1"><h3 className="font-semibold capitalize">{displayStatus(doc.document_type)}</h3>
          {doc.downloadable && <a className={serviceLink} href={fileHref({ source: "export", kind: "file.download", id: record.id, file: doc.id })}>
            Download
          </a>}
        </div>
        <Pill tone={doc.status === "verified" ? "good" : "neutral"}>{doc.status}</Pill>
        {canVerify && doc.status === "uploaded" && doc.downloadable && <ServiceForm action="export.file.verify"
          label="Verify document" hidden={{ id: record.id, file: doc.id }} secondary />}
      </Row>)}</ul> : <p className="text-sm text-slate-600">No documents recorded for this export.</p>}
      <details className="rounded-lg border border-slate-200 p-3"><summary className="cursor-pointer font-semibold">Upload export document</summary>
        <div className="mt-3"><ServiceForm action="export.document" label="Upload document" hidden={{ id: record.id }} multipart>
          <SelectField name="document" label="Document type" values={exportDocumentKinds} />
          <Field label="Document (up to 4 MB)"><input className={field} type="file" name="upload" required
            accept="application/pdf,image/png,image/jpeg,image/webp" /></Field>
        </ServiceForm></div>
      </details>
    </Panel>}
    <Panel title={record ? "Shipment details" : "Create export order"} description="Select the source quotation or sales order to identify the customer.">
      <ServiceForm action="export.save" label="Save export order" hidden={record ? { id: record.id } : {}}>
        <Lineage quote={record?.quote_id ?? quote} order={record?.order_id ?? order} options={options} />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Destination country"><input className={field} name="country" maxLength={80} required defaultValue={record?.destination_country} /></Field>
          <SelectField name="incoterm" label="Incoterm" values={incoterms} value={record?.incoterm ?? "FOB"} />
          <SelectField name="mode" label="Shipment mode" values={shippingModes} value={record?.shipment_mode} />
          <Field label="Port of loading"><input className={field} name="loading" maxLength={120} defaultValue={record?.port_of_loading ?? ""} /></Field>
          <Field label="Port of discharge"><input className={field} name="discharge" maxLength={120} defaultValue={record?.port_of_discharge ?? ""} /></Field>
          <Field label="Container number"><input className={field} name="container" maxLength={80} defaultValue={record?.container_number ?? ""} /></Field>
          <Field label="Seal number"><input className={field} name="seal" maxLength={80} defaultValue={record?.seal_number ?? ""} /></Field>
          <Field label="Shipping bill number"><input className={field} name="shipping_bill" maxLength={100} defaultValue={record?.shipping_bill_number ?? ""} /></Field>
          <Field label="Commercial invoice number"><input className={field} name="invoice" maxLength={100} defaultValue={record?.commercial_invoice_number ?? ""} /></Field>
          <SelectField name="currency" label="Currency" values={currencies} value={record?.currency} />
          <Field label="Shipment value"><input className={field} name="value" type="number" min="0" step="0.01" required defaultValue={record?.total_value ?? 0} /></Field>
          <SelectField name="payment" label="Payment status" values={exportPaymentStatuses} value={record?.payment_status} />
          <SelectField name="status" label="Export status" values={exportStatuses} value={record?.status} />
          <Field label="Estimated ship date"><input className={field} name="estimated" type="date" defaultValue={record?.estimated_ship_date ?? ""} /></Field>
          <Field label="Actual ship date"><input className={field} name="actual" type="date" defaultValue={record?.actual_ship_date ?? ""} /></Field>
        </div>
      </ServiceForm>
    </Panel>
  </div>;
}
