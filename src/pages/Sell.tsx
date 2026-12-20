import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { Smartphone, Mail, Store, ArrowLeft } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { supabase } from "@/lib/supabaseClient";
import { useAuth } from "@/hooks/useAuth";
import SellerApplication from "@/components/vendor/SellerApplication";

const input = "w-full rounded-xl border border-peza-cream-dark bg-white px-3.5 py-3 text-sm text-peza-brown outline-none focus:border-peza-orange focus:ring-4 focus:ring-peza-orange/10";

/** Public front door for sellers: pick phone code or email, then fill in the business form. */
export default function Sell() {
  const navigate = useNavigate();
  const { user, isAuthenticated, isLoading } = useAuth();
  const signedIn = isAuthenticated && !!user;
  const { data: seller, isLoading: sellerLoading } = trpc.vendor.sellerStatus.useQuery(undefined, { enabled: signedIn });

  useEffect(() => { if (seller?.status === "approved") navigate("/vendor", { replace: true }); }, [seller?.status, navigate]);

  if (isAuthenticated && (isLoading || !user || sellerLoading)) return <div className="py-24 text-center text-sm text-gray-400">Loading…</div>;
  if (signedIn && seller) return <SellerApplication key={seller.status} status={seller.status} prefill={seller} />;
  return <SignUp />;
}

function SignUp() {
  const [method, setMethod] = useState<"phone" | "email">("phone");
  return (
    <div className="mx-auto max-w-md px-4 py-8">
      <div className="rounded-3xl bg-gradient-to-br from-peza-brown to-[#5d3a2e] p-6 text-white">
        <Store className="h-8 w-8 text-peza-gold" />
        <h1 className="mt-3 text-2xl font-extrabold">Sell on PEZA</h1>
        <p className="mt-1 text-sm text-white/75">Free to start. Sign up in a minute, then tell us about your shop.</p>
      </div>
      <div className="mt-5 rounded-3xl border border-peza-cream-dark bg-white p-5 shadow-sm">
        <div className="grid grid-cols-2 rounded-xl bg-peza-cream p-1">
          {([["phone", "Phone number", Smartphone], ["email", "Email", Mail]] as const).map(([key, label, Icon]) => (
            <button key={key} type="button" onClick={() => setMethod(key)} className={`flex items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-bold ${method === key ? "bg-white text-peza-brown shadow-sm" : "text-gray-500"}`}><Icon className="h-4 w-4" />{label}</button>
          ))}
        </div>
        <div className="mt-5">{method === "phone" ? <PhoneSignUp /> : <EmailSignUp />}</div>
      </div>
    </div>
  );
}

function PhoneSignUp() {
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const requestCode = trpc.sell.requestCode.useMutation();
  const verifyCode = trpc.sell.verifyCode.useMutation();

  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    try { const r = await requestCode.mutateAsync({ phone }); setSentTo(r.to); toast.success(`Code sent to ${r.to}`); }
    catch (err) { toast.error(err instanceof Error ? err.message : "Couldn't send the code"); }
  }
  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const { tokenHash } = await verifyCode.mutateAsync({ phone, code, name: name.trim() || undefined });
      const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: "magiclink" });
      if (error) throw error;
      // useAuth picks the new session up and this page swaps to the business form.
    } catch (err) { toast.error(err instanceof Error ? err.message : "Couldn't sign you in"); }
    finally { setBusy(false); }
  }

  if (!sentTo) return (
    <form onSubmit={send} className="space-y-3">
      <label className="block"><span className="mb-1 block text-xs font-semibold text-peza-brown">Your name</span><input value={name} onChange={(e) => setName(e.target.value)} className={input} placeholder="e.g. Mwila Banda" autoComplete="name" /></label>
      <label className="block"><span className="mb-1 block text-xs font-semibold text-peza-brown">Phone number</span><input required value={phone} onChange={(e) => setPhone(e.target.value)} className={input} placeholder="097 123 4567" inputMode="tel" autoComplete="tel" /></label>
      <button type="submit" disabled={requestCode.isPending} className="w-full rounded-xl bg-peza-orange py-3 text-sm font-bold text-white disabled:opacity-60">{requestCode.isPending ? "Sending…" : "Send me a code"}</button>
      <p className="text-center text-[11px] text-gray-400">We text you a 6-digit code. Normal SMS rates may apply.</p>
    </form>
  );
  return (
    <form onSubmit={verify} className="space-y-3">
      <button type="button" onClick={() => { setSentTo(null); setCode(""); }} className="flex items-center gap-1 text-xs font-semibold text-gray-500"><ArrowLeft className="h-3.5 w-3.5" /> Change number</button>
      <p className="text-sm text-gray-600">Enter the 6-digit code we sent to <b>{sentTo}</b>.</p>
      <input required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} className={`${input} text-center text-xl font-bold tracking-[0.5em]`} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" />
      <button type="submit" disabled={busy || code.length !== 6} className="w-full rounded-xl bg-peza-orange py-3 text-sm font-bold text-white disabled:opacity-60">{busy ? "Checking…" : "Continue"}</button>
      <button type="button" onClick={() => send()} disabled={requestCode.isPending} className="w-full text-center text-xs font-semibold text-peza-orange">Send a new code</button>
    </form>
  );
}

function EmailSignUp() {
  const [mode, setMode] = useState<"register" | "login">("register");
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const email = form.email.trim().toLowerCase();
    setBusy(true);
    try {
      if (mode === "login") {
        const { error } = await supabase.auth.signInWithPassword({ email, password: form.password });
        if (error) throw error;
      } else {
        if (form.password.length < 8) throw new Error("Use a password with at least 8 characters");
        const { data, error } = await supabase.auth.signUp({ email, password: form.password, options: { data: { name: form.name.trim() || undefined }, emailRedirectTo: `${window.location.origin}/sell` } });
        if (error) throw error;
        if (!data.session) { toast.success("Check your email and tap the link to confirm, then come back here."); setMode("login"); setForm((f) => ({ ...f, password: "" })); }
      }
    } catch (err) { toast.error(err instanceof Error ? err.message : "Something went wrong"); }
    finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="space-y-3">
      {mode === "register" && <label className="block"><span className="mb-1 block text-xs font-semibold text-peza-brown">Your name</span><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={input} autoComplete="name" /></label>}
      <label className="block"><span className="mb-1 block text-xs font-semibold text-peza-brown">Email</span><input required type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className={input} autoComplete="email" /></label>
      <label className="block"><span className="mb-1 block text-xs font-semibold text-peza-brown">Password</span><input required type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} className={input} autoComplete={mode === "login" ? "current-password" : "new-password"} /></label>
      <button type="submit" disabled={busy} className="w-full rounded-xl bg-peza-orange py-3 text-sm font-bold text-white disabled:opacity-60">{busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}</button>
      <button type="button" onClick={() => setMode(mode === "login" ? "register" : "login")} className="w-full text-center text-xs font-semibold text-peza-orange">{mode === "login" ? "New here? Create an account" : "Already have an account? Sign in"}</button>
    </form>
  );
}
