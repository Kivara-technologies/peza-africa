import { useState } from "react";
import { toast } from "sonner";
import { Building2, Plus, RefreshCw, Search, Users, Store, CheckCircle2, ShieldCheck } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Badge, Button, Card, Empty, PageHeader, Stat, Table, Toolbar } from "./ui";

type LeadType = "seller" | "buyer" | "both";
const fmt = (v: number | undefined) => (v ?? 0).toLocaleString("en-GB");

export default function Crm() {
  const [search, setSearch] = useState("");
  const [type, setType] = useState<LeadType | "all">("all");
  const [showCreate, setShowCreate] = useState(false);
  const utils = trpc.useUtils();
  const overview = trpc.crm.overview.useQuery(undefined, { retry: false });
  const leads = trpc.crm.listLeads.useQuery({ limit: 50, offset: 0, search: search || undefined, type: type === "all" ? undefined : type }, { retry: false });
  const [businessName, setBusinessName] = useState("");
  const [leadType, setLeadType] = useState<LeadType>("seller");
  const [category, setCategory] = useState("");
  const [town, setTown] = useState("");
  const [sourceName, setSourceName] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const createLead = trpc.crm.createLead.useMutation({
    onSuccess: async () => {
      toast.success("Lead added to CRM");
      setShowCreate(false); setBusinessName(""); setCategory(""); setTown(""); setSourceName(""); setSourceUrl("");
      await Promise.all([utils.crm.overview.invalidate(), utils.crm.listLeads.invalidate()]);
    },
    onError: (e) => toast.error(e.message),
    onSettled: () => setSaving(false),
  });

  const submit = () => {
    if (!businessName.trim() || !sourceName.trim()) { toast.error("Business name and source name are required"); return; }
    setSaving(true);
    createLead.mutate({
      leadType, businessName: businessName.trim(), category: category.trim() || undefined,
      town: town.trim() || undefined, country: "Zambia", identities: [],
      source: { type: "manual", name: sourceName.trim(), collectionBasis: "manual_research", ...(sourceUrl.trim() ? { url: sourceUrl.trim() } : {}) },
    });
  };

  const stats = overview.data;
  return <div>
    <PageHeader title="CRM & sales pipeline" subtitle="Manage seller and buyer prospects, source provenance and sales follow-up. No outreach is sent from this workspace."
      actions={<Button onClick={() => { void overview.refetch(); void leads.refetch(); }} icon={RefreshCw}>Refresh</Button>} />
    {overview.error ? <Card><div className="flex items-start gap-3"><ShieldCheck className="mt-0.5 h-5 w-5 text-amber-600"/><div><p className="text-sm font-semibold text-stone-800">CRM database not available</p><p className="mt-1 text-xs text-stone-500">{overview.error.message}. The CRM migration must first be reviewed and installed in this environment.</p></div></div></Card> : <>
      <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Stat label="All leads" value={fmt(stats?.total)} hint="Research records" icon={Users}/>
        <Stat label="Seller prospects" value={fmt(stats?.sellers)} hint="Seller or both" icon={Store}/>
        <Stat label="Buyer prospects" value={fmt(stats?.buyers)} hint="Buyer or both" icon={Building2}/>
        <Stat label="Qualified" value={fmt(stats?.qualified)} hint={`${fmt(stats?.contactable)} marked contactable`} icon={CheckCircle2}/>
      </div>
      <Card title="Lead register" action={<Button onClick={() => setShowCreate(v => !v)} icon={Plus}>{showCreate ? "Close" : "Add lead"}</Button>}>
        {showCreate && <div className="mb-5 rounded-xl border border-stone-200 bg-stone-50 p-4">
          <h3 className="text-sm font-semibold text-stone-800">Create prospect record</h3>
          <p className="mt-1 text-xs text-stone-500">Record the business and where the information came from. This does not create marketing consent.</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium text-stone-600">Business name<input value={businessName} onChange={e=>setBusinessName(e.target.value)} className="mt-1 h-9 w-full rounded-lg border border-stone-200 bg-white px-3 text-sm" placeholder="e.g. Lusaka Fresh Produce"/></label>
            <label className="text-xs font-medium text-stone-600">Prospect type<select value={leadType} onChange={e=>setLeadType(e.target.value as LeadType)} className="mt-1 h-9 w-full rounded-lg border border-stone-200 bg-white px-3 text-sm"><option value="seller">Seller</option><option value="buyer">Buyer</option><option value="both">Both</option></select></label>
            <label className="text-xs font-medium text-stone-600">Category<input value={category} onChange={e=>setCategory(e.target.value)} className="mt-1 h-9 w-full rounded-lg border border-stone-200 bg-white px-3 text-sm" placeholder="e.g. Groceries"/></label>
            <label className="text-xs font-medium text-stone-600">Town / city<input value={town} onChange={e=>setTown(e.target.value)} className="mt-1 h-9 w-full rounded-lg border border-stone-200 bg-white px-3 text-sm" placeholder="e.g. Lusaka"/></label>
            <label className="text-xs font-medium text-stone-600">Source name<input value={sourceName} onChange={e=>setSourceName(e.target.value)} className="mt-1 h-9 w-full rounded-lg border border-stone-200 bg-white px-3 text-sm" placeholder="Where was this discovered?"/></label>
            <label className="text-xs font-medium text-stone-600">Source URL (optional)<input value={sourceUrl} onChange={e=>setSourceUrl(e.target.value)} className="mt-1 h-9 w-full rounded-lg border border-stone-200 bg-white px-3 text-sm" placeholder="https://..."/></label>
          </div>
          <div className="mt-4 flex justify-end"><Button tone="primary" loading={saving} onClick={submit}>Save lead</Button></div>
        </div>}
        <Toolbar>
          <div className="relative w-full sm:max-w-sm"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400"/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search business, category or identity" className="h-9 w-full rounded-lg border border-stone-200 bg-white pl-9 pr-3 text-sm"/></div>
          <select value={type} onChange={e=>setType(e.target.value as typeof type)} className="h-9 rounded-lg border border-stone-200 bg-white px-3 text-sm"><option value="all">All prospects</option><option value="seller">Sellers</option><option value="buyer">Buyers</option><option value="both">Both</option></select>
        </Toolbar>
        {leads.error ? <Empty title="Unable to load leads" text={leads.error.message}/> : <Table head={["Business","Type","Category","Location","Status","Score","Created"]} loading={leads.isLoading} empty={!leads.isLoading && (leads.data?.length ?? 0)===0}>
          {(leads.data ?? []).map((lead:any)=><tr key={lead.id} className="hover:bg-stone-50/70">
            <td className="px-4 py-3"><p className="font-medium text-stone-800">{lead.businessName || lead.contactName || "Unnamed prospect"}</p><p className="text-[11px] text-stone-400">{lead.sourceCount} sources · {lead.identityCount} identities</p></td>
            <td className="px-4 py-3 capitalize">{lead.leadType}</td><td className="px-4 py-3 text-stone-600">{lead.category || "—"}</td>
            <td className="px-4 py-3 text-stone-600">{[lead.town,lead.province,lead.country].filter(Boolean).join(", ")}</td>
            <td className="px-4 py-3"><Badge status={lead.status}/></td><td className="px-4 py-3 tabular-nums">{lead.score ?? "—"}</td>
            <td className="px-4 py-3 text-stone-500">{new Date(lead.createdAt).toLocaleDateString("en-GB")}</td>
          </tr>)}
        </Table>}
      </Card>
      <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-900">
        <strong>Consent guardrail:</strong> Adding or qualifying a prospect never authorises marketing. Only an explicit, evidenced opt-in recorded against the exact channel identity can make that identity eligible. No campaign dispatch or agent outreach is enabled.
      </div>
    </>}
  </div>;
}
