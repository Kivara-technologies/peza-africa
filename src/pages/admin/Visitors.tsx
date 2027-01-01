import { format, parseISO } from "date-fns";
import { trpc } from "@/providers/trpc";
import { Card, Empty } from "./ui";
import { ago } from "./format";

const page = (path: string | null) => (!path || path === "/" ? "home page" : path.startsWith("/shop?q=") ? `search "${path.slice(8)}"` : path);
const WORDS: Record<string, string> = { page_view: "Opened", product_view: "Looked at", category_view: "Browsed", add_to_cart: "Added to cart", wa_click: "Tapped WhatsApp", checkout_start: "Started checkout", purchase: "Ordered", click: "Tapped" };

export default function Visitors({ days }: { days: 1 | 7 | 30 | 90 }) {
  const { data, isLoading, error } = trpc.insights.visitors.useQuery({ days }, { refetchInterval: 15_000 });
  if (isLoading) return <Card title="Who's been on the shop"><p className="py-6 text-center text-sm text-stone-400">Loading visitors…</p></Card>;
  if (error || !data) return <Card title="Who's been on the shop"><p className="text-sm text-stone-600">Couldn't load visitors. {error?.message}</p></Card>;
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <Card className="xl:col-span-2" title="Who's been on the shop (tap a person to see their path)" pad={false}>
        {!data.visits.length && <Empty title="No visitors yet" text="Share a link to bring people in." />}
        <ul className="max-h-[480px] divide-y divide-stone-100 overflow-y-auto">
          {data.visits.map((v) => (
            <li key={v.id}>
              <details>
                <summary className="flex cursor-pointer items-center gap-3 px-5 py-3 text-sm">
                  <span className={v.live ? "h-2 w-2 shrink-0 rounded-full bg-emerald-500" : "h-2 w-2 shrink-0 rounded-full bg-stone-300"} title={v.live ? "On the shop now" : "Left"} />
                  <span className="min-w-0 flex-1 truncate font-medium text-stone-900">{v.name || `Visitor ${v.visitor.toUpperCase()}`}<span className="ml-2 text-xs font-normal text-stone-500">from {v.source}{v.device === "mobile" ? " · phone" : v.device ? ` · ${v.device}` : ""}</span></span>
                  <span className="shrink-0 text-xs text-stone-500">{v.live ? "now" : ago(v.lastSeenAt)}</span>
                </summary>
                <ol className="space-y-1.5 bg-stone-50 px-5 py-3 text-xs text-stone-700">
                  {v.steps.map((s, i) => (
                    <li key={i} className="flex gap-3"><span className="shrink-0 tabular-nums text-stone-400">{format(parseISO(s.at), "HH:mm")}</span>
                      <span className="min-w-0 break-words">{WORDS[s.type] ?? s.type} {s.type === "click" ? `"${s.label}" on ${page(s.path)}` : s.product ?? (s.type === "checkout_start" || s.type === "purchase" ? "" : page(s.path))}</span></li>
                  ))}
                </ol>
              </details>
            </li>
          ))}
        </ul>
      </Card>
      <Card title="Most tapped buttons and links">
        {!data.taps.length ? <Empty title="No taps yet" text="Taps appear as people use the shop." /> : (
          <ul className="space-y-2 text-sm">
            {data.taps.map((t) => <li key={t.label + t.path} className="flex justify-between gap-3"><span className="min-w-0 truncate text-stone-700">{t.label}<span className="ml-2 text-xs text-stone-400">{page(t.path)}</span></span><span className="shrink-0 tabular-nums font-medium">{t.taps}</span></li>)}
          </ul>
        )}
      </Card>
    </div>
  );
}
