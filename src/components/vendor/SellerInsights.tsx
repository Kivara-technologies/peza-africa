import { useState } from "react";
import { toast } from "sonner";
import { BarChart3, AlertTriangle, Download, Wallet, XCircle } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { formatK } from "@/lib/money";
import { INSIGHT_PERIODS, ordersCsv, lusakaDay, type InsightPeriod } from "../../../shared/sellerInsights";

const k = (cents: number) => formatK(cents / 100);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDay = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;

/** Seller insights: sales per day, top products, cancellations, earnings after fees, low stock, CSV export. */
export default function SellerInsights() {
  const [days, setDays] = useState<InsightPeriod>(30);
  const [topBy, setTopBy] = useState<"revenue" | "units">("revenue");
  const [downloading, setDownloading] = useState(false);
  const utils = trpc.useUtils();
  const { data, isLoading } = trpc.vendor.insights.useQuery({ days });

  async function downloadCsv() {
    setDownloading(true);
    try {
      const { rows, truncated } = await utils.vendor.exportOrders.fetch();
      if (!rows.length) { toast.info("No orders to download yet."); return; }
      const url = URL.createObjectURL(new Blob([ordersCsv(rows)], { type: "text/csv;charset=utf-8" }));
      const a = Object.assign(document.createElement("a"), { href: url, download: `peza-orders-${lusakaDay(new Date())}.csv` });
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
      toast.success(truncated ? "Downloaded your latest 2,000 order lines" : `Downloaded ${rows.length} order lines`);
    } catch {
      toast.error("Couldn't download your orders. Check your connection and try again.");
    } finally { setDownloading(false); }
  }

  const max = Math.max(1, ...(data?.daily.map((d) => d.revenueCents) ?? [0]));
  const top = topBy === "revenue" ? data?.topByRevenue : data?.topByUnits;
  const ratePct = data ? data.earnings.commissionBps / 100 : 0;

  return <section className="mb-6" aria-labelledby="insights-title">
    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
      <h2 id="insights-title" className="font-extrabold text-peza-brown flex items-center gap-2"><BarChart3 className="w-5 h-5 text-peza-orange" /> Your sales</h2>
      <div className="flex items-center gap-2">
        <div role="group" aria-label="Period" className="flex rounded-xl border border-gray-200 overflow-hidden text-xs font-bold">
          {INSIGHT_PERIODS.map((p) => <button key={p} onClick={() => setDays(p)} aria-pressed={days === p} className={`px-3 py-2 ${days === p ? "bg-peza-orange text-white" : "bg-white text-peza-brown"}`}>{p} days</button>)}
        </div>
        <button onClick={downloadCsv} disabled={downloading} className="flex items-center gap-1.5 text-xs font-bold px-3 py-2 rounded-xl border border-gray-200 bg-white text-peza-brown disabled:opacity-60"><Download className="w-3.5 h-3.5" /> {downloading ? "Preparing…" : "Orders CSV"}</button>
      </div>
    </div>

    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
      <Tile label={`Sales, last ${days} days`} value={data ? k(data.salesCents) : "…"} accent />
      <Tile label="Orders" value={data ? String(data.orders) : "…"} />
      <Tile label="Units sold" value={data ? String(data.units) : "…"} />
      <Tile label="Cancelled" value={data ? `${data.cancelled.items} · ${k(data.cancelled.valueCents)}` : "…"} />
    </div>

    <div className="bg-white rounded-2xl border border-gray-100 p-4 mb-3">
      <p className="text-xs text-gray-500 mb-2">Sales per day (Lusaka time)</p>
      {isLoading ? <div className="h-32 animate-pulse bg-gray-50 rounded-xl" /> : data && data.salesCents > 0 ? <>
        <div className="flex items-end gap-[2px] h-32" role="img" aria-label={`Sales per day for the last ${days} days, total ${k(data.salesCents)}`}>
          {data.daily.map((d) => <div key={d.day} title={`${shortDay(d.day)}: ${k(d.revenueCents)}, ${d.units} units`} className="flex-1 min-w-0 rounded-t bg-peza-orange/80" style={{ height: `${d.revenueCents ? Math.max(4, (d.revenueCents / max) * 100) : 1}%`, opacity: d.revenueCents ? 1 : 0.25 }} />)}
        </div>
        <div className="flex justify-between text-[11px] text-gray-400 mt-1"><span>{shortDay(data.daily[0].day)}</span><span>Best day {k(max)}</span><span>Today</span></div>
      </> : <p className="text-sm text-gray-400 py-6 text-center">No sales in the last {days} days yet. Share your product links on WhatsApp to bring in your first orders.</p>}
    </div>

    <div className="grid lg:grid-cols-3 gap-3">
      <div className="bg-white rounded-2xl border border-gray-100 p-4">
        <div className="flex items-center gap-2 mb-3"><Wallet className="w-5 h-5 text-peza-orange" /><h3 className="font-extrabold text-peza-brown">Earnings after fees</h3></div>
        {data ? <dl className="text-sm space-y-1.5">
          <Row label="Delivered sales" value={k(data.earnings.deliveredCents)} />
          <Row label={ratePct ? `PEZA fee (${ratePct}%)` : "PEZA fee"} value={ratePct ? `-${k(data.earnings.feeCents)}` : "Not set yet"} />
          <div className="border-t border-gray-100 pt-1.5"><Row label="You keep" value={k(data.earnings.netCents)} strong /></div>
        </dl> : <div className="h-20 animate-pulse bg-gray-50 rounded-xl" />}
        <p className="text-[11px] text-gray-400 mt-2">Estimate for delivered items in the last {days} days. PEZA confirms the final amount when it pays you.</p>
      </div>

      <div className="bg-white rounded-2xl border border-gray-100 p-4">
        <div className="flex items-center justify-between gap-2 mb-3">
          <h3 className="font-extrabold text-peza-brown">Top products</h3>
          <div role="group" aria-label="Rank by" className="flex text-[11px] font-bold rounded-lg border border-gray-200 overflow-hidden">
            <button onClick={() => setTopBy("revenue")} aria-pressed={topBy === "revenue"} className={`px-2 py-1 ${topBy === "revenue" ? "bg-peza-brown text-white" : "text-peza-brown"}`}>Kwacha</button>
            <button onClick={() => setTopBy("units")} aria-pressed={topBy === "units"} className={`px-2 py-1 ${topBy === "units" ? "bg-peza-brown text-white" : "text-peza-brown"}`}>Units</button>
          </div>
        </div>
        {top?.length ? <ol className="space-y-2">{top.map((p, i) => <li key={p.name} className="flex items-center gap-2 text-sm"><span className="w-5 text-gray-400 font-bold">{i + 1}</span><span className="flex-1 min-w-0 truncate text-peza-brown font-semibold">{p.name}</span><span className="font-bold text-peza-orange whitespace-nowrap">{topBy === "revenue" ? k(p.revenueCents) : `${p.units} units`}</span></li>)}</ol>
          : <p className="text-sm text-gray-400">Your best sellers will show here after your first orders.</p>}
      </div>

      <div className="bg-white rounded-2xl border border-gray-100 p-4">
        <div className="flex items-center gap-2 mb-3"><AlertTriangle className="w-5 h-5 text-amber-500" /><h3 className="font-extrabold text-peza-brown">Low stock</h3></div>
        {data?.lowStock.products.length ? <>
          <ul className="space-y-2">{data.lowStock.products.slice(0, 6).map((p) => <li key={p.id} className="flex justify-between gap-2 text-sm"><span className="truncate text-peza-brown">{p.name}</span><b className={p.stock === 0 ? "text-red-500" : "text-amber-600"}>{p.stock === 0 ? "Sold out" : `${p.stock} left`}</b></li>)}</ul>
          <p className="text-[11px] text-gray-400 mt-2">Restock, then update the number under My Products so buyers can keep ordering.</p>
        </> : <p className="text-sm text-gray-400">Nothing is running low (all items have more than {data?.lowStock.threshold ?? 3} in stock).</p>}
      </div>
    </div>
    <p className="text-[11px] text-gray-400 mt-2 flex items-center gap-1"><XCircle className="w-3 h-3" /> Cancelled counts items cancelled by you, the buyer or PEZA. Returns are not shown here yet.</p>
  </section>;
}

function Tile({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return <div className="bg-white rounded-2xl border border-gray-100 p-4 min-w-0"><p className="text-xs text-gray-500">{label}</p><p className={`text-lg font-extrabold mt-1 truncate ${accent ? "text-peza-orange" : "text-peza-brown"}`}>{value}</p></div>;
}
function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return <div className="flex justify-between gap-2"><dt className="text-gray-500">{label}</dt><dd className={strong ? "font-extrabold text-peza-brown" : "font-semibold text-peza-brown"}>{value}</dd></div>;
}
