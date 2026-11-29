"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { counterSaleAction } from "@/lib/actions/counter-sale";
import { formatCurrency } from "@/lib/utils/format";

type StockPrice = {
  batch_id: string; bundle: string; location: string | null; profile_code: string; profile_name: string; finish: string;
  pieces: number; piece_length_m: number; kg: number; customer_id: string; price_class: string; rate: number;
  discount_percent: number; discount_limit: number; subtotal: number; gst: number; total: number; fingerprint: string;
  reference_name: string;
};
type Sale = { order_id: string; dispatch_id: string; invoice_id: string };
type StockPage = { rows: StockPrice[]; total: number };
type Settings = { prices: Record<string, number>; limits: Record<string, number> };

export function CounterSale({ settings, owner }: { settings: Settings; owner: boolean }) {
  const [customer, setCustomer] = useState("");
  const [query, setQuery] = useState("");
  const [customers, setCustomers] = useState<{ value: string; label: string }[]>([]);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [stock, setStock] = useState<StockPage | null>(null);
  const [selection, setSelection] = useState<StockPrice | null>(null);
  const [preview, setPreview] = useState<StockPrice | null>(null);
  const [discount, setDiscount] = useState("0");
  const [vehicle, setVehicle] = useState("");
  const [eway, setEway] = useState("");
  const [key, setKey] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [sale, setSale] = useState<Sale | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(async () => {
      const res = await counterSaleAction({ command: "customers", search: query });
      if (active && res.ok) setCustomers(res.data);
    }, 180);
    return () => { active = false; clearTimeout(timer); };
  }, [query]);

  useEffect(() => {
    if (!customer) return;
    let active = true;
    const timer = setTimeout(async () => {
      const res = await counterSaleAction({ command: "stock", customer_id: customer, search, page });
      if (!active) return;
      if (res.ok) setStock(res.data);
      else setError(res.error);
    }, 180);
    return () => { active = false; clearTimeout(timer); };
  }, [customer, search, page, version]);

  async function review() {
    if (!selection) return;
    setPending(true);
    setError("");
    try {
      const res = await counterSaleAction({ command: "preview", customer_id: customer, batch_id: selection.batch_id, discount_percent: Number(discount) });
      if (!res.ok || res.data?.reason) { setError(res.ok ? res.data.reason : res.error); return; }
      setPreview(res.data);
      setKey(crypto.randomUUID());
    } finally {
      setPending(false);
    }
  }

  async function post(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || pending) return;
    setPending(true);
    setError("");
    try {
      const res = await counterSaleAction({ command: "post", customer_id: customer, batch_id: preview.batch_id,
        discount_percent: preview.discount_percent, fingerprint: preview.fingerprint, request_id: key, vehicle_number: vehicle,
        ...(eway.trim() ? { eway_bill_number: eway } : {}) });
      if (!res.ok) { setError(res.error); return; }
      setSale(res.data);
      setSelection(null);
      setPreview(null);
      setVersion((current) => current + 1);
    } finally {
      setPending(false);
    }
  }

  return <div className="space-y-5">
    {sale ? <section className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4" aria-label="Sale confirmation">
      <p role="status" className="font-black text-emerald-950">Sale posted. Stock issued and gate exit recorded.</p>
      <div className="flex flex-wrap gap-4 text-sm font-bold">
        <Link className="underline" href={`/orders/${sale.order_id}`}>Open order</Link>
        <Link className="underline" href={`/api/pdf/invoice/${sale.invoice_id}`}>Invoice PDF</Link>
        <Link className="underline" href={`/api/pdf/counter-gate-pass/${sale.dispatch_id}`}>Gate pass PDF</Link>
      </div>
    </section> : null}
    {error ? <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-800">{error}</p> : null}
    <Card><CardHeader><h2 className="section-title">Free-stock price list</h2></CardHeader><CardContent className="space-y-4">
      <div className="grid gap-3 md:grid-cols-2">
        <div><p className="form-label">Customer</p><SearchableSelect ariaLabel="Counter customer" value={customer} options={customers}
          onSearchChange={setQuery} onChange={(value) => { setCustomer(value); setPage(1); setStock(null); setSelection(null); setPreview(null); setSale(null); setError(""); }} placeholder="Choose an active customer" /></div>
        <label className="space-y-1"><span className="form-label">Find a stocked section</span><input className="form-input" value={search} maxLength={100}
          placeholder="Profile, bundle or finish" onChange={(event) => { setSearch(event.target.value); setPage(1); }} /></label>
      </div>
      {!customer ? <p className="text-sm text-slate-600">Choose a customer to price released bundles for their class.</p> : !stock ? <p role="status">Loading prices...</p> :
        !stock.rows.length ? <p className="text-sm text-slate-600">No complete free bundles with approved prices match this customer and search.</p> :
        <ul className="divide-y rounded-xl border border-slate-200">
          {stock.rows.map((row) => <li key={row.batch_id} className="flex flex-wrap items-center justify-between gap-3 p-3">
            <div className="min-w-0"><p className="break-words font-bold">{row.profile_code} · {row.profile_name}</p>
              <p className="text-sm text-slate-600">{row.bundle} · {row.finish.replaceAll("_", " ")} · {row.pieces} pcs · {row.kg} kg</p>
              {row.location ? <p className="text-xs text-slate-500">{row.location}</p> : null}</div>
            <div className="flex flex-wrap items-center gap-3"><span className="text-sm font-bold">{formatCurrency(row.rate)}/kg</span>
              <Button variant="secondary" type="button" onClick={() => { setSelection(row); setPreview(null); setDiscount("0"); setSale(null); setError(""); }}>Select bundle {row.bundle}</Button>
            </div>
          </li>)}
        </ul>}
      {stock && (stock.total > 10 || page > 1) ? <div className="flex gap-2">
        <Button variant="secondary" disabled={page === 1} onClick={() => setPage((current) => current - 1)}>Previous</Button>
        <Button variant="secondary" disabled={page * 10 >= stock.total} onClick={() => setPage((current) => current + 1)}>Next</Button>
      </div> : null}
    </CardContent></Card>
    {selection ? <Card><CardHeader><h2 className="section-title">Review bundle {selection.bundle}</h2></CardHeader><CardContent className="space-y-4">
      <p className="text-sm capitalize">{selection.price_class} price · {selection.reference_name} · {selection.kg} kg measured net weight</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm font-semibold">Discount % (limit {selection.discount_limit}%)
          <input className="form-input" type="number" min="0" max={selection.discount_limit} step="0.01" value={discount}
            onChange={(event) => { setDiscount(event.target.value); setPreview(null); }} /></label>
        <Button type="button" disabled={pending || discount === ""} onClick={() => void review()}>Review price</Button>
      </div>
      {preview ? <form className="space-y-3" onSubmit={post}>
        <dl className="grid gap-2 rounded-xl bg-slate-50 p-3 sm:grid-cols-3">
          <div><dt>Net price</dt><dd className="font-black">{formatCurrency(preview.subtotal)}</dd></div>
          <div><dt>GST</dt><dd className="font-black">{formatCurrency(preview.gst)}</dd></div>
          <div><dt>Total</dt><dd className="font-black">{formatCurrency(preview.total)}</dd></div>
        </dl>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm font-semibold">Pickup vehicle<input className="form-input" required minLength={4} maxLength={20} value={vehicle} onChange={(event) => setVehicle(event.target.value)} /></label>
          <label className="grid gap-1 text-sm font-semibold">E-way bill number<input className="form-input" maxLength={40} value={eway} onChange={(event) => setEway(event.target.value)} /></label>
        </div>
        <Button disabled={pending}>Post sale, invoice and gate pass</Button>
      </form> : null}
    </CardContent></Card> : null}
    {owner ? <CounterPricing settings={settings} onSave={() => { setPreview(null); setVersion((current) => current + 1); }} /> : null}
  </div>;
}

function CounterPricing({ settings, onSave }: { settings: Settings; onSave: () => void }) {
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = new FormData(event.currentTarget);
    const kind = String(input.get("kind"));
    const name = String(input.get("name"));
    const value = Number(input.get("value"));
    setPending(true);
    try {
      const response = kind === "price"
        ? await counterSaleAction({ command: "price.save", price_class: name as "retail" | "dealer" | "fabricator", surcharge_per_kg: value })
        : await counterSaleAction({ command: "discount.save", role: name as "owner" | "admin", limit_percent: value });
      setMessage(response.ok ? "Pricing settings saved." : response.error);
      if (response.ok) onSave();
    } finally {
      setPending(false);
    }
  }
  return <details className="space-y-3 rounded-xl border bg-white p-4">
    <summary className="cursor-pointer font-bold">Customer class prices and role discounts</summary>
    <p className="text-sm text-slate-600">Set the class surcharge over the current metal, conversion and finishing rates. Each sale also checks the commercial floor.</p>
    {[{ kind: "price", names: ["dealer", "fabricator", "retail"], suffix: "surcharge (INR/kg)", values: settings.prices, max: 10000 },
      { kind: "discount", names: ["owner", "admin"], suffix: "maximum discount (%)", values: settings.limits, max: 100 }].flatMap((group) =>
        group.names.map((name) => <form key={`${group.kind}-${name}`} className="flex flex-wrap items-end gap-3" onSubmit={save}>
          <input type="hidden" name="kind" value={group.kind} /><input type="hidden" name="name" value={name} />
          <label className="grid gap-1 text-sm font-semibold capitalize">{name} {group.suffix}
            <input className="form-input" type="number" name="value" required min="0" max={group.max} step="0.01" defaultValue={group.values[name]} /></label>
          <Button variant="secondary" disabled={pending}>Save {name}</Button>
        </form>))}
    {message ? <p role="status" className="text-sm font-semibold">{message}</p> : null}
  </details>;
}
