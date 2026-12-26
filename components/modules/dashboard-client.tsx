"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, Boxes, Check, ChevronDown, Factory, FileText, Truck, Users, Wrench } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { NumberTicker } from "@/components/ui/number-ticker";
import { formatDate } from "@/lib/utils/format";
import { cn } from "@/lib/utils/cn";
import type { DashboardView } from "@/lib/auth/role-experience";
import { formatBilletStockWeight, formatStockWeight, type StockSnapshot } from "@/lib/dashboard/stock-snapshot";
import { roundHalfUp } from "@/lib/calculations/pcda/rounding";


export function DashboardTabs({
  allowedViews,
  initialView,
  operationalResources,
  operationsHref,
  quoteRows,
  orderRows,
  productionCount,
  pendingDispatchCount,
  activeCustomerCount,
  monthlyQuoteCount,
  monthlyOrderCount,
  dispatchCount,
  dieCorrectionCount,
  lowInventoryRows = [],
  lowInventoryCount = 0,
  delayedOrderCount = 0,
  orderStageDistribution = [],
  qualityHoldCount = 0,
  todayJobCount = 0,
  pendingQuoteCount = 0,
  stock = null
}: any) {
  const [activeTab, setActiveTab] = useState<DashboardView>(initialView);
  const attentionTotal = [delayedOrderCount, lowInventoryCount, qualityHoldCount, pendingQuoteCount, dieCorrectionCount]
    .filter((value): value is number => typeof value === "number").reduce((total, value) => total + value, 0);
  const orderDistributionTotal = orderStageDistribution.reduce((total: number, row: { count: number }) => total + row.count, 0);
  const totalStatus = Math.max(orderDistributionTotal, 1);

  const allTabs: { id: DashboardView; label: string }[] = [
    { id: "owner", label: "Owner View" },
    { id: "sales", label: "Sales Pipeline" },
    { id: "operations", label: "Operations" }
  ];
  const tabs = allTabs.filter((tab) => allowedViews.includes(tab.id));

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 rounded-[24px] border border-[#eaeaea] bg-white p-4 shadow-[0_18px_45px_rgba(17,17,17,0.035)] sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-neutral-950">Good morning</h2>
          <p className="mt-1 text-sm font-medium text-neutral-500">A clean operating snapshot across quotation, production, dispatch and inventory.</p>
        </div>
        {tabs.length > 1 ? <div className="flex rounded-2xl border border-neutral-200 bg-neutral-50 p-1">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "rounded-xl px-3.5 py-2 text-xs font-semibold text-neutral-500 transition-all duration-200 hover:text-neutral-950 sm:text-sm",
                activeTab === tab.id && "bg-white text-neutral-950 shadow-sm ring-1 ring-black/[0.04]"
              )}
              type="button"
            >
              {tab.label}
            </button>
          ))}
        </div> : null}
      </div>

      {activeTab === "operations" ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {operationalResources.includes("production") ? <StatCard icon={Factory} label="Active Production Jobs" rawValue={productionCount} change="Current" comparison="Jobs excluding completed and cancelled" tone="blue" /> : null}
          {operationalResources.includes("dispatches") ? <StatCard icon={Truck} label="Open Order Backlog" rawValue={pendingDispatchCount} change={dispatchCount ? `${dispatchCount} shipped MTD` : "No shipments MTD"} comparison="Undelivered orders, including partial shipments" tone="yellow" /> : null}
          {operationalResources.includes("quality") ? <StatCard icon={Check} label="Quality Holds" rawValue={qualityHoldCount} change={qualityHoldCount ? "Review" : "Clear"} comparison="Rejected or rework inspections" tone="purple" /> : null}
          {operationalResources.includes("inventory") ? <StatCard icon={Boxes} label="Low Stock" rawValue={lowInventoryCount} change={lowInventoryCount ? "Reorder" : "No shortages"} comparison="Exact item count at or below reorder level" tone="green" /> : null}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard icon={Users} label="Active Customers" rawValue={activeCustomerCount} change={monthlyOrderCount ? `${monthlyOrderCount} orders MTD` : "No orders MTD"} comparison="Customers with confirmed orders" tone="green" />
          <StatCard icon={FileText} label="Open Quotes" rawValue={pendingQuoteCount} change={pendingQuoteCount ? "Follow up" : "None open"} comparison="Sent or approved quotes, excludes expired validity" tone="purple" />
          <StatCard icon={Factory} label={activeTab === "sales" ? "Orders Converted" : "Floor Load"} rawValue={activeTab === "sales" ? monthlyOrderCount : productionCount} change={activeTab === "sales" ? "This month" : "Live"} comparison={activeTab === "sales" ? "Confirmed customer orders" : "Jobs in production"} tone="blue" />
          <StatCard icon={activeTab === "sales" ? FileText : Truck} label={activeTab === "sales" ? "Quotes Pending" : "Open Order Backlog"} rawValue={activeTab === "sales" ? pendingQuoteCount : pendingDispatchCount} change={activeTab === "sales" ? "Follow up" : `${dispatchCount} shipped MTD`} comparison={activeTab === "sales" ? "Open commercial follow-ups" : "Undelivered orders; readiness requires dispatch checks"} tone="yellow" />
        </div>
      )}

      {activeTab === "owner" ? (
        <div className="animate-in fade-in space-y-6">
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
            <Card>
              <CardContent>
                <SectionHeading title="Activity Counts" action="MTD" />
                <div className="mt-7 flex flex-col gap-8 2xl:flex-row 2xl:items-end 2xl:justify-between">
                  <div>
                    <p className="text-5xl font-bold tracking-tight text-neutral-950"><NumberTicker value={monthlyQuoteCount + monthlyOrderCount + dispatchCount} duration={1000} /></p>
                    <p className="mt-3 text-sm font-medium text-neutral-500">Quote, order and shipment events through today; one order can have several events</p>
                  </div>
                  <div className="grid w-full gap-5 sm:grid-cols-3 2xl:w-[26rem] 2xl:shrink-0">
                    <ActivityGrid title="Quotes" active={monthlyQuoteCount} />
                    <ActivityGrid title="Orders" active={monthlyOrderCount} />
                    <ActivityGrid title="Dispatch" active={dispatchCount} />
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent>
                <SectionHeading title="Order Stage Distribution" action="Current" />
                <div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-[190px_minmax(0,1fr)] sm:items-center">
                  <DonutChart total={orderDistributionTotal} segments={orderStageDistribution.map((row: { count: number }) => row.count)} />
                  <div className="space-y-4">
                    {orderStageDistribution.map((row: { stage: string; count: number }) => <ProgressItem key={row.stage} icon={FileText} label={row.stage.replaceAll("_", " ")} value={row.count} total={totalStatus} color="bg-neutral-950" />)}
                    <Link href="/reports" className="mt-2 inline-flex w-full items-center justify-center rounded-2xl bg-neutral-950 px-4 py-3 text-sm font-semibold text-white transition hover:bg-neutral-800">View all</Link>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          <StockPosition stock={stock} />

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,0.8fr)_minmax(0,1.25fr)_minmax(0,1fr)]">
            <Card>
              <CardContent>
                <SectionHeading title="Tasks / Approvals" />
                <div className="mt-5 space-y-3">
                  <TaskCard title="Delayed orders" value={delayedOrderCount} href="/orders" tone={delayedOrderCount ? "critical" : "ok"} />
                  <TaskCard title="Pending quotes" value={pendingQuoteCount} href="/quotes" tone={pendingQuoteCount ? "warning" : "ok"} />
                  <TaskCard title="QC holds" value={qualityHoldCount} href="/quality" tone={qualityHoldCount ? "critical" : "ok"} />
                  <TaskCard title="Die correction" value={dieCorrectionCount} href="/dies" tone={dieCorrectionCount ? "warning" : "ok"} />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent>
                <SectionHeading title="Recent Activity" href="/orders" />
                <div className="mt-5 space-y-3">
                  {orderRows.length ? orderRows.slice(0, 5).map((order: any) => (
                    <Link key={order.id} href={`/orders/${order.id}`} className="group flex items-center justify-between gap-4 rounded-2xl border border-neutral-100 bg-white p-4 transition hover:border-neutral-200 hover:bg-neutral-50">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-neutral-950 group-hover:underline">{order.order_number}</p>
                        <p className="mt-1 truncate text-xs font-medium text-neutral-500">{order.customers?.company_name || order.customers?.customer_name || "Customer"} · Dispatch {formatDate(order.expected_dispatch_date)}</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <Badge value={order.current_stage} />
                      </div>
                    </Link>
                  )) : <div className="empty-mini">No recent orders yet.</div>}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent>
                <SectionHeading title="Upcoming Events" href="/production" />
                <div className="mt-5 space-y-4">
                  <EventItem time="Today" title="Production jobs" meta={`${todayJobCount} active floor jobs`} accent="bg-[#8b5cf6]" />
                  <EventItem time="This week" title="Dispatch follow-up" meta={`${pendingDispatchCount} orders pending movement`} accent="bg-[#60a5fa]" />
                  <EventItem time="Toolroom" title="Die correction" meta={`${dieCorrectionCount} dies need attention`} accent="bg-neutral-950" />
                  <EventItem time="Inventory" title="Low stock review" meta={`${lowInventoryCount} items at or below reorder`} accent="bg-[#eab308]" />
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      ) : null}

      {activeTab === "sales" ? (
        <div className="animate-in fade-in grid grid-cols-1 gap-6 xl:grid-cols-2">
          <Card>
            <CardContent>
              <SectionHeading title="Sales Pipeline" href="/quotes" />
              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <MiniMetric label="Quotes generated" value={monthlyQuoteCount} />
                <MiniMetric label="Orders converted" value={monthlyOrderCount} />
                <MiniMetric label="Open quotes" value={pendingQuoteCount} />
                <MiniMetric label="Active customers" value={activeCustomerCount} />
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent>
              <SectionHeading title="Recent Quotes" href="/quotes" />
              <div className="mt-5 space-y-3">
                {quoteRows.length ? quoteRows.map((quote: any) => (
                  <Link key={quote.id} href={`/quotes/${quote.id}`} className="flex items-center justify-between gap-4 rounded-2xl border border-neutral-100 p-4 transition hover:border-neutral-200 hover:bg-neutral-50">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-neutral-950">{quote.quote_number}</p>
                      <p className="mt-1 truncate text-xs font-medium text-neutral-500">{quote.customers?.company_name || quote.customers?.customer_name || "Customer"} · {formatDate(quote.quote_date)}</p>
                    </div>
                    <div className="shrink-0 text-right">
                      <Badge value={quote.status} />
                    </div>
                  </Link>
                )) : <div className="empty-mini">No quotations yet. Create a quote to start building sales pipeline.</div>}
              </div>
            </CardContent>
          </Card>
        </div>
      ) : null}

      {activeTab === "operations" ? (
        <div className="animate-in fade-in grid grid-cols-1 gap-6 xl:grid-cols-2">
          <Card>
            <CardContent>
              <SectionHeading title="Operations Snapshot" href={operationsHref} />
              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                {operationalResources.includes("production") ? <MiniMetric label="Active production jobs" value={productionCount} /> : null}
                {operationalResources.includes("dispatches") ? <MiniMetric label="Open order backlog" value={pendingDispatchCount} /> : null}
                {operationalResources.includes("production") ? <MiniMetric label="Today's jobs" value={todayJobCount} /> : null}
                <MiniMetric label="Attention items" value={attentionTotal} />
              </div>
            </CardContent>
          </Card>
          {operationalResources.includes("inventory") ? <Card>
            <CardContent>
              <SectionHeading title="Low Inventory Watchlist" href="/inventory" />
              <div className="mt-5 space-y-3">
                {lowInventoryRows.length ? lowInventoryRows.map((item: any) => (
                  <div key={item.id} className="rounded-2xl border border-neutral-100 p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-neutral-950">{item.item_code}</p>
                        <p className="mt-1 truncate text-xs font-medium text-neutral-500">{item.item_name}</p>
                      </div>
                      <Boxes className="h-4 w-4 text-neutral-500" />
                    </div>
                    <div className="mt-4 h-2 rounded-full bg-neutral-100">
                      <div className="h-full max-w-full rounded-full bg-[#f43f5e]" style={{ width: `${Math.min(100, Math.max(8, (Number(item.current_stock ?? 0) / Math.max(Number(item.reorder_level ?? 1), 1)) * 100))}%` }} />
                    </div>
                    <p className="mt-2 text-xs font-semibold text-neutral-500">{Number(item.current_stock ?? 0).toLocaleString("en-IN")} {item.unit} / reorder {Number(item.reorder_level ?? 0).toLocaleString("en-IN")}</p>
                  </div>
                )) : <div className="empty-mini">No low inventory items right now.</div>}
              </div>
            </CardContent>
          </Card> : null}
        </div>
      ) : null}
    </div>
  );
}

function StockPosition({ stock }: { stock: StockSnapshot | null }) {
  if (!stock) {
    return (
      <Card>
        <CardContent>
          <SectionHeading title="Stock Position" href="/inventory" />
          <div className="empty-mini mt-5">Stock data is unavailable. Refresh to retry; no stock totals can be stated.</div>
        </CardContent>
      </Card>
    );
  }
  const billetMeta = stock.billetPieceCount === null
    ? `${stock.billetBatchCount} available batches`
    : `${stock.billetPieceCount.toLocaleString("en-IN")} ${stock.billetPieceCount === 1 ? "billet" : "billets"} in ${stock.billetBatchCount.toLocaleString("en-IN")} ${stock.billetBatchCount === 1 ? "lot" : "lots"}`;
  const tiles = [
    { label: "Billets in stock", value: formatBilletStockWeight(stock.billetKg), meta: billetMeta, href: "/foundry", tone: "" },
    { label: "Finished profiles", value: formatStockWeight(stock.finishedKg), meta: `${stock.finishedPieces.toLocaleString("en-IN")} pieces, QC released`, href: "/inventory", tone: "" },
    { label: "Reserved for orders", value: formatStockWeight(stock.reservedKg), meta: "Held against confirmed orders", href: "/inventory", tone: "" },
    { label: "On QC hold", value: formatStockWeight(stock.holdKg), meta: "Not dispatchable until released", href: "/quality", tone: stock.holdKg > 0 ? "warn" : "" },
    { label: "Low stock items", value: String(stock.lowItemCount), meta: `${stock.outOfStockCount} out of stock, ${stock.consumableItemCount} tracked`, href: "/inventory", tone: stock.lowItemCount > 0 ? "warn" : "" }
  ];
  return (
    <Card>
      <CardContent>
        <SectionHeading title="Stock Position" href="/inventory" />
        <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          {tiles.map((tile) => (
            <Link key={tile.label} href={tile.href} className={cn("rounded-2xl border p-4 transition hover:bg-neutral-50", tile.tone === "warn" ? "border-amber-200 bg-amber-50/60" : "border-neutral-100 bg-white")}>
              <p className="text-xs font-semibold uppercase tracking-wide text-neutral-500">{tile.label}</p>
              <p className="mt-2 text-2xl font-bold tracking-tight text-neutral-950">{tile.value}</p>
              <p className="mt-1 text-xs font-medium text-neutral-500">{tile.meta}</p>
            </Link>
          ))}
        </div>
        {stock.billetUnmappedLegacyCount > 0 ? (
          <Link href="/inventory/billet-reconciliation" className="mt-3 inline-block text-sm font-medium text-amber-800 underline">
            Reconcile {stock.billetUnmappedLegacyCount} historical billet {stock.billetUnmappedLegacyCount === 1 ? "lot" : "lots"} to include their physical stock
          </Link>
        ) : null}
        {stock.billetByAlloy.length || stock.finishedByFinish.length ? (
          <div className="mt-5 grid gap-5 md:grid-cols-2">
            <StockBreakdown title="Billets by alloy" rows={stock.billetByAlloy.map((r) => ({ label: r.alloy, kg: r.kg }))} total={stock.billetKg} formatWeight={formatBilletStockWeight} />
            <StockBreakdown title="Profiles by finish" rows={stock.finishedByFinish.map((r) => ({ label: r.finish, kg: r.kg }))} total={stock.finishedByFinish.reduce((sum, r) => sum + r.kg, 0)} />
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function StockBreakdown({ title, rows, total, formatWeight = formatStockWeight }: { title: string; rows: { label: string; kg: number }[]; total: number; formatWeight?: (kg: number) => string }) {
  return (
    <div>
      <p className="text-sm font-semibold text-neutral-950">{title}</p>
      <div className="mt-3 space-y-3">
        {rows.length ? rows.slice(0, 6).map((row) => (
          <div key={row.label}>
            <div className="flex items-center justify-between text-xs font-medium text-neutral-600">
              <span className="truncate">{row.label}</span>
              <span>{formatWeight(row.kg)}</span>
            </div>
            <div className="mt-1 h-1.5 rounded-full bg-neutral-100">
              <div className="h-1.5 rounded-full bg-neutral-950" style={{ width: `${total > 0 ? Math.max(2, roundHalfUp((row.kg / total) * 100)) : 0}%` }} />
            </div>
          </div>
        )) : <p className="text-xs text-neutral-500">No stock recorded.</p>}
      </div>
    </div>
  );
}

function StatCard({ icon: Icon, label, rawValue, change, comparison, tone }: { icon: any; label: string; rawValue: number; change: string; comparison: string; tone: "green" | "purple" | "blue" | "yellow" }) {
  const toneClass = {
    green: "bg-emerald-50 text-emerald-600",
    purple: "bg-violet-50 text-violet-600",
    blue: "bg-sky-50 text-sky-600",
    yellow: "bg-yellow-50 text-yellow-600"
  }[tone];

  return (
    <div className="group rounded-[20px] border border-[#eaeaea] bg-white p-5 shadow-[0_18px_45px_rgba(17,17,17,0.035)] transition-all duration-200 hover:-translate-y-0.5 hover:border-neutral-300 hover:shadow-[0_22px_50px_rgba(17,17,17,0.06)]">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl border border-neutral-100 bg-neutral-50 text-neutral-500"><Icon className="h-4 w-4" /></span>
          <p className="text-sm font-semibold text-neutral-800">{label}</p>
        </div>
        <ChevronDown className="h-4 w-4 text-neutral-300" />
      </div>
      <div className="mt-8 flex items-end gap-3">
        <p className="text-4xl font-bold tracking-tight text-neutral-950"><NumberTicker value={rawValue} duration={1000} /></p>
        <span className={cn("mb-1 rounded-full px-2 py-1 text-xs font-bold", toneClass)}>{change}</span>
      </div>
      <p className="mt-3 text-sm font-medium text-neutral-500">{comparison}</p>
    </div>
  );
}

function SectionHeading({ title, action, href }: { title: string; action?: string; href?: string }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <h3 className="text-base font-bold tracking-tight text-neutral-950">{title}</h3>
      {href ? <Link href={href} className="inline-flex items-center gap-1 rounded-xl border border-neutral-200 bg-white px-3 py-2 text-xs font-semibold text-neutral-700 transition hover:border-neutral-300 hover:bg-neutral-50">View all <ArrowRight className="h-3.5 w-3.5" /></Link> : null}
      {action ? <span className="rounded-xl border border-neutral-200 bg-white px-3 py-2 text-xs font-semibold text-neutral-700">{action}</span> : null}
    </div>
  );
}

function ActivityGrid({ title, active }: { title: string; active: number }) {
  return (
    <div className="min-w-0">
      <p className="mb-3 truncate text-sm font-semibold text-neutral-700">{title}</p>
      <div className="grid grid-cols-7 gap-1.5">
        {Array.from({ length: 28 }).map((_, index) => (
          <span key={index} className={cn("h-4 rounded-md bg-neutral-100", index < Math.min(active, 28) && (index % 5 === 0 ? "bg-[#60a5fa]" : "bg-[#8b5cf6]"))} />
        ))}
      </div>
    </div>
  );
}

function DonutChart({ total, segments }: { total: number; segments: number[] }) {
  const safeTotal = Math.max(total, 1);
  const colors = ["#8b5cf6", "#eab308", "#60a5fa", "#111111"];
  const gradient = segments.reduce<{ cursor: number; stops: string[] }>((acc, value, index) => {
    const start = acc.cursor;
    const end = start + (value / safeTotal) * 100;
    return { cursor: end, stops: [...acc.stops, `${colors[index % colors.length]} ${start}% ${end}%`] };
  }, { cursor: 0, stops: [] }).stops.join(", ");

  return (
    <div className="mx-auto flex h-44 w-44 items-center justify-center rounded-full" style={{ background: `conic-gradient(${gradient || "#eeeeee 0% 100%"})` }}>
      <div className="flex h-32 w-32 flex-col items-center justify-center rounded-full bg-white shadow-inner">
        <p className="text-xs font-semibold text-neutral-500">Total</p>
        <p className="text-4xl font-bold tracking-tight text-neutral-950"><NumberTicker value={total} duration={800} /></p>
      </div>
    </div>
  );
}

function ProgressItem({ icon: Icon, label, value, total, color }: { icon: any; label: string; value: number; total: number; color: string }) {
  return (
    <div className="grid grid-cols-[32px_1fr_auto] items-center gap-3">
      <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-neutral-50 text-neutral-500 ring-1 ring-neutral-100"><Icon className="h-4 w-4" /></span>
      <div>
        <div className="h-2 rounded-full bg-neutral-100"><div className={cn("h-full rounded-full", color)} style={{ width: `${Math.min(100, roundHalfUp((value / Math.max(total, 1)) * 100))}%` }} /></div>
        <p className="mt-1 text-xs font-medium text-neutral-500">{label}</p>
      </div>
      <p className="text-sm font-bold text-neutral-950"><NumberTicker value={value} duration={600} /></p>
    </div>
  );
}

function TaskCard({ title, value, href, tone }: { title: string; value: number; href: string; tone: "critical" | "warning" | "ok" }) {
  const accent = tone === "critical" ? "text-[#f43f5e] bg-rose-50" : tone === "warning" ? "text-[#eab308] bg-yellow-50" : "text-[#22c55e] bg-emerald-50";
  return (
    <Link href={href} className="flex items-center justify-between gap-3 rounded-2xl border border-neutral-100 p-4 transition hover:border-neutral-200 hover:bg-neutral-50">
      <div className="flex items-center gap-3">
        <span className={cn("flex h-9 w-9 items-center justify-center rounded-2xl", accent)}>{tone === "ok" ? <Check className="h-4 w-4" /> : <Wrench className="h-4 w-4" />}</span>
        <div>
          <p className="text-sm font-semibold text-neutral-950">{title}</p>
          <p className="text-xs font-medium text-neutral-500">Needs review</p>
        </div>
      </div>
      <p className="text-xl font-bold text-neutral-950"><NumberTicker value={value} duration={600} /></p>
    </Link>
  );
}

function EventItem({ time, title, meta, accent }: { time: string; title: string; meta: string; accent: string }) {
  return (
    <div className="relative rounded-2xl border border-neutral-100 bg-white p-4 pl-5 transition hover:border-neutral-200 hover:bg-neutral-50">
      <span className={cn("absolute left-0 top-4 h-10 w-1 rounded-r-full", accent)} />
      <p className="text-xs font-semibold uppercase tracking-[0.12em] text-neutral-500">{time}</p>
      <p className="mt-2 text-sm font-semibold text-neutral-950">{title}</p>
      <p className="mt-1 text-xs font-medium text-neutral-500">{meta}</p>
    </div>
  );
}

function MiniMetric({ label, value }: { label: string; value: string | number }) {
  const isNumeric = typeof value === "number";
  return (
    <div className="rounded-2xl border border-neutral-100 bg-neutral-50/70 p-4">
      <p className="text-xs font-semibold uppercase tracking-[0.12em] text-neutral-500">{label}</p>
      <p className="mt-3 text-3xl font-bold tracking-tight text-neutral-950">{isNumeric ? <NumberTicker value={value} /> : value}</p>
    </div>
  );
}
