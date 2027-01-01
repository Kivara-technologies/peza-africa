import { useState } from "react";
import { useSearchParams } from "react-router";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { format, parseISO } from "date-fns";
import { Eye, MessageCircle, ShoppingCart, Users, Copy, Download, Share2, Lightbulb } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/providers/trpc";
import { formatK } from "@/lib/money";
import { campaignLink, SHARE_PLACES, type SharePlace } from "../../../shared/campaignLink";
import { suggestions } from "../../../shared/suggestions";
import Visitors from "./Visitors";
import { Button, Card, Empty, PageHeader, Stat, Table, Tabs } from "./ui";

const RANGES = [{ value: "1", label: "Today" }, { value: "7", label: "7 days" }, { value: "30", label: "30 days" }, { value: "90", label: "90 days" }];
const CHANNELS: Record<string, string> = { direct: "Typed or saved link", organic_search: "Google and other search", paid_search: "Search ads", paid_social: "Social ads", social: "Social media", whatsapp: "WhatsApp", ai_search: "AI assistants", email: "Email", referral: "Other websites" };
type Sort = "views" | "carts" | "whatsapp" | "ignored";

const change = (now: number, before: number) => (before > 0 ? ((now - before) / before) * 100 : null);
const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast.success("Link copied"), () => toast.error("Couldn't copy. Press and hold the link to copy it."));

function Bars({ items }: { items: { label: string; value: number; note?: string }[] }) {
  if (!items.length) return <Empty title="Nothing yet" text="Make a share link to bring people in." />;
  const max = Math.max(...items.map((i) => i.value), 1);
  return (
    <ul className="space-y-3">
      {items.map((i) => (
        <li key={i.label}>
          <div className="flex items-baseline justify-between gap-3 text-sm"><span className="truncate text-stone-700">{i.label}</span><span className="shrink-0 tabular-nums font-medium text-stone-900">{i.value}{i.note && <span className="ml-1.5 text-xs font-normal text-stone-500">{i.note}</span>}</span></div>
          <div className="mt-1 h-1.5 rounded-full bg-stone-100"><div className="h-full rounded-full bg-amber-400" style={{ width: `${(i.value / max) * 100}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}

function LinkMaker({ path, onPath }: { path: string; onPath: (p: string) => void }) {
  const [place, setPlace] = useState<SharePlace>("whatsapp");
  const [name, setName] = useState("");
  const link = campaignLink(path || "/", place, name || `${place}-${format(new Date(), "d-MMM")}`);
  const field = "h-9 w-full rounded-lg border border-stone-200 bg-white px-3 text-sm outline-none focus:border-stone-400";
  return (
    <div className="space-y-3">
      <p className="text-sm text-stone-600">Post this link instead of the plain one. "What your posts brought" then shows how many people each post brought.</p>
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="text-xs text-stone-500">Page<input className={field} value={path} onChange={(e) => onPath(e.target.value)} placeholder="/ or /product/12" /></label>
        <label className="text-xs text-stone-500">Where you'll post it<select className={field} value={place} onChange={(e) => setPlace(e.target.value as SharePlace)}>{Object.entries(SHARE_PLACES).map(([v, p]) => <option key={v} value={v}>{p.label}</option>)}</select></label>
        <label className="text-xs text-stone-500">Name this post<input className={field} value={name} onChange={(e) => setName(e.target.value)} placeholder="January offers" /></label>
      </div>
      <p className="break-all rounded-lg bg-stone-50 p-3 text-xs text-stone-700">{link}</p>
      <div className="flex flex-wrap gap-2">
        <Button tone="primary" icon={Copy} onClick={() => copy(link)}>Copy link</Button>
        <Button icon={Share2} onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(link)}`, "_blank", "noopener")}>Share on WhatsApp</Button>
      </div>
    </div>
  );
}

export default function Insights() {
  const [params, setParams] = useSearchParams();
  const range = RANGES.some((r) => r.value === params.get("days")) ? params.get("days")! : "7";
  const days = Number(range) as 1 | 7 | 30 | 90;
  const [sort, setSort] = useState<Sort>("views");
  const [path, setPath] = useState("/");
  const { data, isLoading, error, refetch } = trpc.insights.report.useQuery({ days }, { refetchInterval: 60_000 });

  const header = <PageHeader title="Visitors & clicks" subtitle="Who came to the shop, what they looked at, and what to do about it" actions={<Tabs value={range} onChange={(v) => setParams({ days: v }, { replace: true })} options={RANGES} />} />;
  if (isLoading) return <div>{header}<Card><p className="py-16 text-center text-sm text-stone-400">Counting visitors…</p></Card></div>;
  if (error || !data) return <div>{header}<Card><div className="py-10 text-center"><p className="text-sm text-stone-600">Couldn't load the numbers. {error?.message}</p><div className="mt-3"><Button onClick={() => refetch()}>Try again</Button></div></div></Card></div>;

  const t = data.totals, p = data.previous, f = data.funnel;
  const tips = suggestions(data);
  const products = [...data.products]
    .filter((x) => sort !== "ignored" || (x.views >= 3 && x.carts + x.whatsapp === 0))
    .sort((a, b) => (sort === "carts" ? b.carts - a.carts : sort === "whatsapp" ? b.whatsapp - a.whatsapp : 0) || b.views - a.views)
    .slice(0, 30);
  const download = () => {
    const cell = (v: unknown) => `"${String(v).replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`;
    const lines = [["Product", "Price (K)", "Stock", "Views", "People", "Added to cart", "WhatsApp taps", "Sold"], ...data.products.map((x) => [x.name, x.price, x.stock, x.views, x.viewers, x.carts, x.whatsapp, x.sold])];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff" + lines.map((l) => l.map(cell).join(",")).join("\r\n")], { type: "text/csv" }));
    a.download = `peza-products-${days}-days.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div>
      {header}
      <p className="mb-3 text-xs text-stone-500">
        <span className="mr-2 inline-flex items-center gap-1.5 font-medium text-emerald-700"><span className="h-2 w-2 rounded-full bg-emerald-500" />{data.live} in the last 30 minutes</span>
        {data.automated > 0 && <span>{data.automated} visits that look automated are not counted. </span>}
        {data.trackingSince && <span>Records start {format(parseISO(data.trackingSince), "d MMM yyyy")}.</span>}
      </p>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Visitors" icon={Users} tone="sky" value={t.visitors} trend={change(t.visitors, p.visitors)} hint={<span>{data.returning} came back</span>} />
        <Stat label="Product views" icon={Eye} tone="violet" value={t.productViews} trend={change(t.productViews, p.productViews)} hint={<span>{f.viewedProduct} people</span>} />
        <Stat label="WhatsApp taps" icon={MessageCircle} tone="emerald" value={t.whatsapp} trend={change(t.whatsapp, p.whatsapp)} hint={<span>asking to buy</span>} />
        <Stat label="Added to cart" icon={ShoppingCart} tone="amber" value={t.carts} trend={change(t.carts, p.carts)} hint={<span>{t.checkouts} at checkout · {t.orders} ordered</span>} />
      </div>

      {tips.length > 0 && (
        <div className="mt-4 rounded-xl border border-amber-200 bg-gradient-to-r from-amber-50 to-white p-5">
          <p className="flex items-center gap-2 text-[13px] font-semibold text-amber-900"><Lightbulb className="h-4 w-4" /> What to do next</p>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-stone-700">{tips.map((tip) => <li key={tip}>{tip}</li>)}</ul>
        </div>
      )}

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="Visitors by day">
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.series} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="#f0eeeb" />
                <XAxis dataKey="day" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "#a8a29e" }} tickFormatter={(d: string) => format(parseISO(d), "d MMM")} minTickGap={24} />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "#a8a29e" }} />
                <Tooltip labelFormatter={(d) => format(parseISO(String(d)), "EEE d MMM")} />
                <Area type="monotone" dataKey="visitors" name="Visitors" stroke="#d97706" strokeWidth={2} fill="#fef3c7" />
                <Area type="monotone" dataKey="actions" name="Cart + WhatsApp" stroke="#059669" strokeWidth={2} fill="#d1fae5" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title="From visit to order">
          <Bars items={[["Visited", f.visitors], ["Looked at a product", f.viewedProduct], ["Added to cart or tapped WhatsApp", f.interested], ["Started checkout", f.checkout], ["Ordered online", f.ordered]].map(([label, value]) => ({ label: String(label), value: Number(value), note: f.visitors ? `${Math.round((Number(value) / f.visitors) * 100)}%` : undefined }))} />
        </Card>
      </div>

      <div className="mt-4"><Visitors days={days} /></div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <Tabs value={sort} onChange={setSort} options={[{ value: "views", label: "Most viewed" }, { value: "whatsapp", label: "Most asked about" }, { value: "carts", label: "Most added to cart" }, { value: "ignored", label: "Viewed, no interest" }]} />
        <Button size="sm" icon={Download} onClick={download} disabled={!data.products.length}>Download spreadsheet</Button>
      </div>
      <div className="mt-3">
        <Table head={["Product", "Views", "People", "Cart", "WhatsApp", "Sold", "Stock", ""]} empty={!products.length}>
          {products.map((x) => (
            <tr key={x.id} className="hover:bg-stone-50">
              <td className="px-4 py-2.5"><a href={`/product/${x.id}`} target="_blank" rel="noreferrer" className="flex items-center gap-3"><img src={x.image ?? ""} alt="" loading="lazy" className="h-9 w-9 rounded-md bg-stone-100 object-cover" /><span className="min-w-0"><span className="block max-w-[140px] truncate sm:max-w-[260px] font-medium text-stone-900">{x.name}</span><span className="text-xs text-stone-500">{formatK(x.price)}</span></span></a></td>
              <td className="px-4 tabular-nums">{x.views}</td>
              <td className="px-4 tabular-nums">{x.viewers}</td>
              <td className="px-4 tabular-nums">{x.carts}</td>
              <td className="px-4 tabular-nums">{x.whatsapp}</td>
              <td className="px-4 tabular-nums">{x.sold}</td>
              <td className={x.stock <= 5 ? "px-4 tabular-nums font-semibold text-rose-600" : "px-4 tabular-nums"}>{x.stock}</td>
              <td className="px-4"><Button size="sm" tone="ghost" icon={Share2} onClick={() => { setPath(`/product/${x.id}`); document.getElementById("share-link")?.scrollIntoView({ behavior: "smooth" }); }}>Promote</Button></td>
            </tr>
          ))}
        </Table>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card title="Where they came from"><Bars items={data.channels.map((c) => ({ label: c.source ? `${CHANNELS[c.channel] ?? c.channel} · ${c.source}` : CHANNELS[c.channel] ?? c.channel, value: c.visitors, note: c.interested ? `${c.interested} interested` : undefined }))} /></Card>
        <Card title="What they searched for"><Bars items={data.searches.map((s) => ({ label: s.term, value: s.searches, note: s.matches === 0 ? "you don't stock it" : undefined }))} /></Card>
        <Card title="Popular categories"><Bars items={data.categories.map((c) => ({ label: c.slug, value: c.views, note: c.actions ? `${c.actions} taps` : undefined }))} /></Card>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" title="Busiest hours (Lusaka time)">
          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={Array.from({ length: 24 }, (_, hour) => ({ hour, visitors: data.hours.find((h) => h.hour === hour)?.visitors ?? 0 }))} margin={{ top: 8, right: 8, left: -24, bottom: 0 }}>
                <XAxis dataKey="hour" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "#a8a29e" }} tickFormatter={(h: number) => `${h}h`} />
                <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "#a8a29e" }} />
                <Tooltip labelFormatter={(h) => `${h}:00`} />
                <Bar dataKey="visitors" name="Visitors" fill="#f59e0b" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card title="Phone or computer"><Bars items={data.devices.map((d) => ({ label: d.device === "mobile" ? "Phone" : d.device === "desktop" ? "Computer" : d.device === "tablet" ? "Tablet" : "Unknown", value: d.visitors }))} />
          <p className="mt-5 text-[11px] font-medium uppercase tracking-[0.08em] text-stone-400">First page they landed on</p>
          <ul className="mt-2 space-y-1 text-sm">{data.landings.map((l) => <li key={l.path} className="flex justify-between gap-3"><span className="truncate text-stone-600">{l.path === "/" ? "Home page" : l.path}</span><span className="tabular-nums">{l.visitors}</span></li>)}</ul>
        </Card>
      </div>

      <div id="share-link" className="mt-4 grid scroll-mt-20 gap-4 xl:grid-cols-2">
        <Card title="Bring people in: make a share link"><LinkMaker path={path} onPath={setPath} /></Card>
        <Card title="What your posts brought"><Bars items={data.campaigns.map((c) => ({ label: c.source ? `${c.campaign} · ${c.source}` : c.campaign, value: c.visitors, note: `${c.productViews} views · ${c.interested} interested` }))} /></Card>
      </div>
    </div>
  );
}
