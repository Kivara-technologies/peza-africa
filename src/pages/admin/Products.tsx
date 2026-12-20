import { useState } from "react";
import { useSearchParams } from "react-router";
import { toast } from "sonner";
import { Check, Eye, EyeOff, Star, X, Zap } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Badge, Button, Confirm, Pager, PageHeader, SearchBox, Table, Tabs, Toolbar } from "./ui";
import { ago, cx, k, useDebounced } from "./format";

type Filter = "pending" | "all" | "live" | "hidden" | "low" | "seller-blocked" | "rejected" | "auto";
type Review = { id: number; name: string; d: "approve" | "reject" } | { id: number; name: string; d: "unpublish" };
const LIMIT = 30;

export default function Products() {
  const [params] = useSearchParams();
  const [filter, setFilter] = useState<Filter>("pending");
  const [search, setSearch] = useState(params.get("seller") ?? "");
  const [offset, setOffset] = useState(0);
  const q = useDebounced(search);
  const utils = trpc.useUtils();
  const { data: badges } = trpc.admin.badges.useQuery();
  const listFilter = filter === "auto" ? "all" : filter;
  const { data, isLoading } = trpc.admin.products.useQuery({ filter: listFilter, search: q || undefined, limit: LIMIT, offset }, { enabled: filter !== "auto" });
  const { data: auto, isLoading: autoLoading } = trpc.admin.autoPublished.useQuery(undefined, { enabled: filter === "auto" });
  const [review, setReview] = useState<Review | null>(null);
  const done = () => { setReview(null); utils.admin.invalidate(); };
  const reviewProduct = trpc.admin.reviewProduct.useMutation({ onSuccess: (r) => { toast.success(r.status === "approved" ? (r.nowTrusted ? "Approved. This seller is now trusted." : "Product approved") : "Product rejected"); done(); }, onError: (e) => toast.error(e.message) });
  const unpublish = trpc.admin.unpublishProduct.useMutation({ onSuccess: () => { toast.success("Product taken off the shop"); done(); }, onError: (e) => toast.error(e.message) });
  const update = trpc.admin.updateProduct.useMutation({ onSuccess: () => utils.admin.products.invalidate(), onError: (e) => toast.error(e.message) });
  const [stockEdit, setStockEdit] = useState<{ id: number; value: string } | null>(null);

  const toggle = (id: number, field: "isActive" | "featured" | "isDeal", value: boolean, msg: string) => update.mutate({ id, [field]: value }, { onSuccess: () => toast.success(msg) });
  const saveStock = () => { if (!stockEdit) return; const n = Number(stockEdit.value); if (!Number.isInteger(n) || n < 0) return toast.error("Enter a whole number"); update.mutate({ id: stockEdit.id, stock: n }, { onSuccess: () => { toast.success("Stock updated"); setStockEdit(null); } }); };

  return (
    <div>
      <PageHeader title="Products" subtitle="Hide listings that break the rules, feature products on the home page and fix stock." />
      <Toolbar>
        <Tabs value={filter} onChange={(f) => { setFilter(f); setOffset(0); }} options={[{ value: "pending", label: "Waiting for approval", count: badges?.products }, { value: "auto", label: "Recently auto-published" }, { value: "all", label: "All" }, { value: "rejected", label: "Not approved" }, { value: "live", label: "Live" }, { value: "hidden", label: "Hidden by admin" }, { value: "low", label: "Low stock" }, { value: "seller-blocked", label: "Seller not approved" }]} />
        <SearchBox value={search} onChange={(v) => { setSearch(v); setOffset(0); }} placeholder="Product or seller" />
      </Toolbar>
      {filter === "auto" ? <AutoTable rows={auto} loading={autoLoading} onUnpublish={(r) => setReview({ id: r.id, name: r.name, d: "unpublish" })} /> : <Table loading={isLoading} empty={!data?.products.length} head={["Product", "Seller", "Price", "Stock", "Sold", "Shown", "Home page", ""]}>
        {data?.products.map((p) => {
          const live = p.isActive && p.status === "approved" && !p.sellerHidden && (p.ownStock || p.sellerStatus === "approved");
          return (
            <tr key={p.id} className={cx("hover:bg-stone-50/80", !live && "bg-stone-50/50")}>
              <td className="px-4 py-2.5"><div className="flex items-center gap-3"><img src={p.image} alt="" loading="lazy" className={cx("h-11 w-11 rounded-lg border border-stone-100 object-cover", !live && "opacity-50 grayscale")} /><div className="min-w-0 max-w-[260px]"><p className="truncate font-medium text-stone-900">{p.name}</p><p className="truncate text-xs text-stone-500">{p.category || "Uncategorised"} · #{p.id}</p></div></div></td>
              <td className="px-4 py-2.5"><p className="truncate text-stone-700">{p.ownStock ? "PEZA stock" : p.seller}</p>{!p.ownStock && p.sellerStatus !== "approved" && <Badge status={p.sellerStatus || "pending"} label={`Seller ${p.sellerStatus || "not approved"}`} />}</td>
              <td className="px-4 py-2.5 tabular-nums"><p className="text-stone-900">{k(p.price)}</p>{p.comparePrice && p.comparePrice > p.price && <p className="text-xs text-stone-400 line-through">{k(p.comparePrice)}</p>}</td>
              <td className="px-4 py-2.5">
                {stockEdit?.id === p.id ? (
                  <div className="flex items-center gap-1"><input autoFocus value={stockEdit.value} onChange={(e) => setStockEdit({ id: p.id, value: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") saveStock(); if (e.key === "Escape") setStockEdit(null); }} className="h-7 w-16 rounded-md border border-stone-300 px-2 text-sm tabular-nums outline-none focus:ring-2 focus:ring-amber-300" /><button onClick={saveStock} className="text-xs font-medium text-amber-700">Save</button></div>
                ) : (
                  <button onClick={() => setStockEdit({ id: p.id, value: String(p.stock) })} className={cx("rounded px-1.5 py-0.5 tabular-nums hover:bg-stone-100", p.stock <= 5 ? "font-semibold text-rose-600" : "text-stone-700")} title="Click to change">{p.stock}</button>
                )}
              </td>
              <td className="px-4 py-2.5 tabular-nums text-stone-600">{p.sold}</td>
              <td className="px-4 py-2.5"><Badge status={live ? "live" : p.status === "pending" ? "pending" : p.status === "rejected" ? "rejected" : "hidden"} label={live ? (p.autoPublished ? "Live (auto)" : "Live") : p.status === "pending" ? "Waiting" : p.status === "rejected" ? "Not approved" : p.sellerHidden ? "Hidden (seller)" : "Hidden"} />{p.status === "rejected" && p.reviewNote && <p className="mt-1 max-w-[160px] truncate text-xs text-stone-500" title={p.reviewNote}>{p.reviewNote}</p>}</td>
              <td className="px-4 py-2.5">
                <div className="flex gap-1">
                  <button title={p.featured ? "Remove from featured" : "Feature on home page"} onClick={() => toggle(p.id, "featured", !p.featured, p.featured ? "Removed from featured" : "Featured on the home page")} className={cx("rounded-md p-1.5", p.featured ? "bg-amber-100 text-amber-700" : "text-stone-300 hover:bg-stone-100 hover:text-stone-600")}><Star className={cx("h-4 w-4", p.featured && "fill-current")} /></button>
                  <button title={p.isDeal ? "Remove from deals" : "Add to flash deals"} onClick={() => toggle(p.id, "isDeal", !p.isDeal, p.isDeal ? "Removed from deals" : "Added to flash deals")} className={cx("rounded-md p-1.5", p.isDeal ? "bg-rose-100 text-rose-700" : "text-stone-300 hover:bg-stone-100 hover:text-stone-600")}><Zap className={cx("h-4 w-4", p.isDeal && "fill-current")} /></button>
                </div>
              </td>
              <td className="px-4 py-2.5 text-right">
                {!p.ownStock && p.status !== "approved" ? <div className="flex justify-end gap-1.5"><Button size="sm" tone="success" icon={Check} onClick={() => setReview({ id: p.id, name: p.name, d: "approve" })}>Approve</Button>{p.status === "pending" && <Button size="sm" icon={X} onClick={() => setReview({ id: p.id, name: p.name, d: "reject" })}>Reject</Button>}</div> :
                <button onClick={() => toggle(p.id, "isActive", !p.isActive, p.isActive ? "Product hidden from the shop" : "Product shown in the shop")} className={cx("inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium", p.isActive ? "border-stone-200 bg-white text-stone-700 hover:bg-stone-50" : "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100")}>
                  {p.isActive ? <><EyeOff className="h-3.5 w-3.5" /> Hide</> : <><Eye className="h-3.5 w-3.5" /> Show</>}
                </button>}
              </td>
            </tr>
          );
        })}
      </Table>}
      {filter !== "auto" && <Pager offset={offset} limit={LIMIT} total={data?.total ?? 0} onChange={setOffset} />}
      {review && <Confirm open onClose={() => setReview(null)} loading={reviewProduct.isPending || unpublish.isPending}
        title={review.d === "approve" ? `Approve "${review.name}"?` : review.d === "reject" ? `Reject "${review.name}"?` : `Take "${review.name}" off the shop?`}
        text={review.d === "approve" ? "It goes live now and the seller is told. A seller's third approved product makes them trusted." : review.d === "reject" ? "The seller sees your reason and can edit the product to send it again." : "Shoppers stop seeing it. The seller can't put it back; you can show it again here."}
        confirmLabel={review.d === "approve" ? "Approve" : review.d === "reject" ? "Reject" : "Take off shop"} tone={review.d === "approve" ? "success" : "danger"} note={review.d === "reject" ? "required" : "optional"}
        onConfirm={(note) => review.d === "unpublish" ? unpublish.mutate({ id: review.id, note: note || undefined }) : reviewProduct.mutate({ id: review.id, decision: review.d, note: note || undefined })} />}
    </div>
  );
}

function AutoTable({ rows, loading, onUnpublish }: { rows?: { id: number; name: string; image: string; price: number; stock: number; isActive: boolean; sellerHidden: boolean; publishedAt: Date; seller: string }[]; loading: boolean; onUnpublish: (r: { id: number; name: string }) => void }) {
  return (
    <>
      <p className="mb-3 text-sm text-stone-500">These went live by themselves because the seller is trusted. Check them and take off anything that breaks the rules.</p>
      <Table loading={loading} empty={!rows?.length} head={["Product", "Seller", "Price", "Stock", "Went live", ""]}>
        {rows?.map((r) => (
          <tr key={r.id} className="hover:bg-stone-50/80">
            <td className="px-4 py-2.5"><div className="flex items-center gap-3"><img src={r.image} alt="" loading="lazy" className="h-11 w-11 rounded-lg border border-stone-100 object-cover" /><p className="max-w-[260px] truncate font-medium text-stone-900">{r.name}</p></div></td>
            <td className="px-4 py-2.5 text-stone-700">{r.seller}</td>
            <td className="px-4 py-2.5 tabular-nums">{k(r.price)}</td>
            <td className="px-4 py-2.5 tabular-nums text-stone-700">{r.stock}</td>
            <td className="px-4 py-2.5 text-stone-600">{ago(r.publishedAt)}{!r.isActive && " · off the shop"}</td>
            <td className="px-4 py-2.5 text-right">{r.isActive && <Button size="sm" icon={EyeOff} onClick={() => onUnpublish(r)}>Unpublish</Button>}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}
