import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { trpc } from "@/providers/trpc";
import { useAuth } from "@/hooks/useAuth";
import { toast } from "sonner";
import { Package, Plus, Pencil, Trash2, LogIn, TrendingUp, Eye, EyeOff, ImagePlus, BadgeCheck, Clock } from "lucide-react";
import { shrinkImage } from "@/lib/shrinkImage";

import { formatK } from "@/lib/money";
import VendorOrders from "@/components/vendor/VendorOrders";
import SellerApplication from "@/components/vendor/SellerApplication";
import SellerInsights from "@/components/vendor/SellerInsights";
type ProductForm = { name: string; description: string; price: string; comparePrice: string; image: string; categorySlug: string; whatsappNumber: string; laybyMonths: string; stock: string };
const emptyForm: ProductForm = { name: "", description: "", price: "", comparePrice: "", image: "", categorySlug: "", whatsappNumber: "", laybyMonths: "", stock: "10" };
  const fmtK = formatK;

export default function Vendor() {
  const navigate = useNavigate();
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<ProductForm>(emptyForm);
  const utils = trpc.useUtils();
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const { data: categories } = trpc.category.list.useQuery();
  const { data: seller, isLoading: sellerLoading } = trpc.vendor.sellerStatus.useQuery(undefined, { enabled: isAuthenticated });
  const approved = seller?.status === "approved";
  const { data: myProducts } = trpc.vendor.myProducts.useQuery(undefined, { enabled: isAuthenticated && approved });
  const { data: trust } = trpc.vendor.trust.useQuery(undefined, { enabled: isAuthenticated && approved });
  const { data: summary } = trpc.vendor.salesSummary.useQuery(undefined, { enabled: isAuthenticated && approved });
  const { data: inventory } = trpc.vendor.inventory.useQuery(undefined, { enabled: isAuthenticated && approved });
  const addMutation = trpc.vendor.addProduct.useMutation({ onSuccess: (p) => { toast.success(p.status === "approved" ? "Product is live" : "Sent to PEZA for approval"); utils.vendor.trust.invalidate(); utils.vendor.myProducts.invalidate(); utils.vendor.salesSummary.invalidate(); utils.vendor.inventory.invalidate(); utils.vendor.insights.invalidate(); setShowForm(false); setForm(emptyForm); }, onError: (err) => toast.error(err.message || "Couldn't save product") });
  const updateMutation = trpc.vendor.updateProduct.useMutation({ onSuccess: () => { toast.success("Product updated. If it was live, PEZA may check it again."); utils.vendor.trust.invalidate(); utils.vendor.myProducts.invalidate(); utils.vendor.inventory.invalidate(); utils.vendor.insights.invalidate(); setShowForm(false); setEditingId(null); setForm(emptyForm); }, onError: (err) => toast.error(err.message || "Couldn't update product") });
  const deleteMutation = trpc.vendor.deleteProduct.useMutation({ onSuccess: () => { toast.success("Product removed"); utils.vendor.myProducts.invalidate(); utils.vendor.salesSummary.invalidate(); utils.vendor.inventory.invalidate(); utils.vendor.insights.invalidate(); }, onError: (err) => toast.error(err.message || "Couldn't remove product") });

  const hideMutation = trpc.vendor.setHidden.useMutation({ onSuccess: (r) => { toast.success(r.hidden ? "Product unpublished" : "Product published again"); utils.vendor.myProducts.invalidate(); }, onError: (err) => toast.error(err.message) });
  async function pickPhoto(file?: File) {
    if (!file) return;
    setUploading(true);
    try { const dataUrl = await shrinkImage(file); const { url } = await utils.client.vendor.uploadImage.mutate({ dataUrl }); setForm((f) => ({ ...f, image: url })); }
    catch (err) { toast.error(err instanceof Error ? err.message : "Couldn't upload the photo"); }
    finally { setUploading(false); if (fileRef.current) fileRef.current.value = ""; }
  }

  if (!authLoading && !isAuthenticated) return <div className="max-w-md mx-auto px-4 py-16 text-center"><LogIn className="w-10 h-10 text-peza-orange mx-auto mb-3" /><h1 className="text-xl font-extrabold text-peza-brown mb-2">Sign in to sell on PEZA</h1><p className="text-sm text-gray-500 mb-5">List products, manage inventory and track sales.</p><button onClick={() => navigate("/login")} className="bg-peza-orange text-white font-bold px-6 py-3 rounded-xl">Log In</button></div>;

  if (isAuthenticated && sellerLoading) return <div className="py-24 text-center text-sm text-gray-400">Loading…</div>;
  if (seller && !approved) return <SellerApplication key={seller.status} status={seller.status} prefill={seller} />;

  function startEdit(p: NonNullable<typeof myProducts>[number]) { setEditingId(p.id); setForm({ name: p.name, description: p.description ?? "", price: p.price, comparePrice: p.comparePrice ?? "", image: p.image, categorySlug: p.categorySlug ?? "", whatsappNumber: p.whatsappNumber ?? "", laybyMonths: p.laybyMonths?.toString() ?? "", stock: p.stock.toString() }); setShowForm(true); }
  function submit() {
    if (!form.name.trim() || !form.price || !form.image.trim() || !form.categorySlug) return toast.error("Name, price, photo, and category are required");
    const payload = { name: form.name.trim(), description: form.description.trim() || undefined, price: Number(form.price), comparePrice: form.comparePrice ? Number(form.comparePrice) : undefined, image: form.image.trim(), categorySlug: form.categorySlug, whatsappNumber: form.whatsappNumber.trim() || undefined, laybyMonths: form.laybyMonths ? Number(form.laybyMonths) : undefined, stock: Number(form.stock) || 0 };
    if (editingId) updateMutation.mutate({ id: editingId, ...payload });
    else addMutation.mutate(payload);
  }

  return <div className="max-w-6xl mx-auto px-4 pb-10">
    <div className="flex items-center justify-between mb-5"><div><p className="text-xs font-bold uppercase tracking-widest text-peza-orange">Seller Centre</p><h1 className="text-2xl font-extrabold text-peza-brown">Vendor Dashboard</h1><button onClick={() => navigate("/returns")} className="mt-1 text-xs font-semibold text-peza-orange underline">Peza returns & refunds policy (applies to all sellers)</button></div><button onClick={() => { setEditingId(null); setForm(emptyForm); setShowForm(!showForm); }} className="flex items-center gap-1.5 bg-peza-orange text-white text-sm font-bold px-4 py-2.5 rounded-xl"><Plus className="w-4 h-4" /> List Product</button></div>
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5"><div className="bg-white rounded-2xl border border-gray-100 p-4"><p className="text-xs text-gray-500">Revenue</p><p className="text-xl font-extrabold text-peza-orange mt-1">{fmtK(summary?.totalRevenue ?? 0)}</p></div><div className="bg-white rounded-2xl border border-gray-100 p-4"><p className="text-xs text-gray-500">Units sold</p><p className="text-xl font-extrabold text-peza-brown mt-1">{summary?.unitsSold ?? 0}</p></div><div className="bg-white rounded-2xl border border-gray-100 p-4"><p className="text-xs text-gray-500">Listings</p><p className="text-xl font-extrabold text-peza-brown mt-1">{summary?.productCount ?? 0}</p></div><div className="bg-white rounded-2xl border border-gray-100 p-4"><p className="text-xs text-gray-500">Units in stock</p><p className="text-xl font-extrabold text-peza-brown mt-1">{inventory?.totalUnits ?? 0}</p></div></div>
    {trust && <div className={`mb-5 flex items-start gap-3 rounded-2xl border p-4 text-sm ${trust.trusted ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-amber-200 bg-amber-50 text-amber-900"}`}>
      {trust.trusted ? <BadgeCheck className="mt-0.5 h-5 w-5 shrink-0" /> : <Clock className="mt-0.5 h-5 w-5 shrink-0" />}
      <div>{trust.trusted
        ? <><p className="font-bold">Trusted seller</p><p>New products you add go live straight away.</p></>
        : <><p className="font-bold">{trust.revoked ? "New products are checked by PEZA" : `${trust.approvedByPeza} of 3 products approved`}</p><p>{trust.revoked ? "Each new product waits for PEZA to approve it before shoppers see it." : `PEZA checks your first 3 products. ${trust.needed} more approval${trust.needed === 1 ? "" : "s"} and your new products go live by themselves.`}</p></>}
        {seller?.pilotEndsAt && <p className="mt-1 text-xs opacity-80">Free pilot until {new Date(seller.pilotEndsAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Lusaka" })}.</p>}
      </div></div>}
    <VendorOrders />
    <SellerInsights />
    {showForm && <div className="bg-white rounded-2xl border border-peza-cream-dark p-4 mb-6 space-y-3"><h2 className="font-bold text-peza-brown">{editingId ? "Edit Product" : "New Product"}</h2><input placeholder="Product name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="w-full border border-peza-cream-dark rounded-lg px-3 py-2 text-sm" /><textarea placeholder="Description" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="w-full border border-peza-cream-dark rounded-lg px-3 py-2 text-sm" rows={2} /><div className="grid grid-cols-2 gap-3"><input placeholder="Price (K)" type="number" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} className="border border-peza-cream-dark rounded-lg px-3 py-2 text-sm" /><input placeholder="Compare-at price" type="number" value={form.comparePrice} onChange={(e) => setForm({ ...form, comparePrice: e.target.value })} className="border border-peza-cream-dark rounded-lg px-3 py-2 text-sm" /></div><div className="flex items-center gap-3">{form.image ? <img src={form.image} alt="" className="h-16 w-16 rounded-lg border border-peza-cream-dark object-cover" /> : <div className="grid h-16 w-16 place-items-center rounded-lg border border-dashed border-peza-cream-dark text-gray-300"><ImagePlus className="h-6 w-6" /></div>}<input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => pickPhoto(e.target.files?.[0])} /><button type="button" onClick={() => fileRef.current?.click()} disabled={uploading} className="rounded-lg border border-peza-cream-dark px-3 py-2 text-sm font-semibold text-peza-brown disabled:opacity-60">{uploading ? "Uploading…" : form.image ? "Change photo" : "Add photo"}</button></div><select value={form.categorySlug} onChange={(e) => setForm({ ...form, categorySlug: e.target.value })} className="w-full border border-peza-cream-dark rounded-lg px-3 py-2 text-sm"><option value="">Select category</option>{categories?.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}</select><div className="grid grid-cols-3 gap-3"><input placeholder="WhatsApp number" value={form.whatsappNumber} onChange={(e) => setForm({ ...form, whatsappNumber: e.target.value })} className="border border-peza-cream-dark rounded-lg px-3 py-2 text-sm" /><input placeholder="Layby months" type="number" value={form.laybyMonths} onChange={(e) => setForm({ ...form, laybyMonths: e.target.value })} className="border border-peza-cream-dark rounded-lg px-3 py-2 text-sm" /><input placeholder="Stock" type="number" value={form.stock} onChange={(e) => setForm({ ...form, stock: e.target.value })} className="border border-peza-cream-dark rounded-lg px-3 py-2 text-sm" /></div><div className="flex gap-2"><button onClick={submit} disabled={addMutation.isPending || updateMutation.isPending} className="flex-1 bg-peza-orange text-white font-bold py-2.5 rounded-xl disabled:opacity-60">{editingId ? "Save Changes" : "List Product"}</button><button onClick={() => { setShowForm(false); setEditingId(null); setForm(emptyForm); }} className="px-4 py-2.5 rounded-xl border border-peza-cream-dark text-peza-brown font-semibold">Cancel</button></div></div>}
    <h2 className="font-bold text-peza-brown mb-3 flex items-center gap-2"><Package className="w-4 h-4" /> My Products</h2>
    {myProducts?.length ? <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">{myProducts.map((p) => <div key={p.id} className="bg-white rounded-2xl border border-gray-100 p-3"><img src={p.image} alt={p.name} className="w-full aspect-[4/3] rounded-xl object-cover" /><div className="pt-3"><p className="font-semibold text-sm text-peza-brown truncate">{p.name}</p><p className="text-xs text-gray-500">{formatK(Number(p.price))} · Stock: {p.stock}</p><p className="mt-1.5"><StatusPill p={p} /></p>{p.status === "rejected" && p.reviewNote && <p className="mt-1.5 rounded-lg bg-red-50 px-2 py-1.5 text-xs text-red-700">PEZA says: {p.reviewNote}</p>}<div className="flex gap-2 mt-3"><button onClick={() => startEdit(p)} className="flex-1 py-2 rounded-lg border border-gray-200 text-xs font-bold flex justify-center gap-1"><Pencil className="w-3.5 h-3.5" /> Edit</button>{p.status === "approved" && p.isActive && <button onClick={() => hideMutation.mutate({ id: p.id, hidden: !p.sellerHidden })} disabled={hideMutation.isPending} title={p.sellerHidden ? "Publish again" : "Unpublish"} className="py-2 px-3 rounded-lg border border-gray-200 text-gray-600 disabled:opacity-60">{p.sellerHidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}</button>}<button onClick={() => { if (confirm(`Remove "${p.name}"?`)) deleteMutation.mutate({ id: p.id }); }} className="py-2 px-3 rounded-lg border border-red-200 text-red-500"><Trash2 className="w-3.5 h-3.5" /></button></div></div></div>)}</div> : <div className="text-center py-10 text-gray-400"><TrendingUp className="w-8 h-8 mx-auto mb-2" /><p className="text-sm">No products yet. Tap "List Product" to add your first one.</p></div>}
  </div>;
}

function StatusPill({ p }: { p: { status: string; isActive: boolean; sellerHidden: boolean } }) {
  const [label, tone] = !p.isActive ? ["Taken off by PEZA", "bg-stone-100 text-stone-600"]
    : p.status === "pending" ? ["Waiting for PEZA", "bg-amber-50 text-amber-800"]
    : p.status === "rejected" ? ["Not approved", "bg-red-50 text-red-700"]
    : p.sellerHidden ? ["Unpublished", "bg-stone-100 text-stone-600"] : ["Live", "bg-emerald-50 text-emerald-800"];
  return <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-bold ${tone}`}>{label}</span>;
}
