// Phone sign-up for sellers: a 6-digit code by SMS (Infobip), then a Supabase session.
// Pure helpers live here so they can be unit-tested; the router wires them to the database.
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { maskPhone } from "./phone.js";

export const OTP_TTL_MS = 10 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;
/** Auth users who signed up by phone get a placeholder address on our own domain. It never receives mail. */
export const PHONE_EMAIL_DOMAIN = "phone.peza.africa";

export const generateCode = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

/** Keyed hash, bound to the phone, so a stolen table row can't be replayed or brute-forced offline cheaply. */
export function hashCode(phone: string, code: string, secret: string): string {
  return createHmac("sha256", secret).update(`${phone}:${code}`).digest("hex");
}

export function codeMatches(phone: string, code: string, storedHash: string, secret: string): boolean {
  const a = Buffer.from(hashCode(phone, code, secret), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export const phoneToEmail = (e164: string) => `${e164.replace(/\D/g, "")}@${PHONE_EMAIL_DOMAIN}`;
export const isPhoneEmail = (email: string | null | undefined) => !!email && email.toLowerCase().endsWith(`@${PHONE_EMAIL_DOMAIN}`);

export function otpSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.OTP_SECRET || env.SUPABASE_SERVICE_ROLE_KEY || null;
}

export const smsText = (code: string) => `Your Peza seller code is ${code}. It expires in 10 minutes. Never share it with anyone.`;

export type SmsResult = { ok: true } | { ok: false; notConfigured?: boolean; error: string };

/** Send one SMS through Infobip. Never throws; never logs the code or the full number. */
export async function sendSms(toE164: string, text: string, env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): Promise<SmsResult> {
  const key = env.INFOBIP_API_KEY;
  const base = env.INFOBIP_BASE_URL;
  if (!key || !base) return { ok: false, notConfigured: true, error: "sms_not_configured" };
  const from = env.INFOBIP_SMS_SENDER?.trim() || "Peza";
  try {
    const res = await fetchImpl(`https://${base}/sms/2/text/advanced`, {
      method: "POST",
      headers: { Authorization: `App ${key}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ messages: [{ from, destinations: [{ to: toE164.replace(/\D/g, "") }], text }] }),
      signal: AbortSignal.timeout(8000),
    });
    const json = (await res.json().catch(() => ({}))) as { messages?: { status?: { groupName?: string; description?: string } }[] };
    const group = json.messages?.[0]?.status?.groupName;
    if (res.ok && group !== "REJECTED" && group !== "UNDELIVERABLE") return { ok: true };
    const why = json.messages?.[0]?.status?.description ?? `http_${res.status}`;
    console.warn(`[sms] to ${maskPhone(toE164)} failed: ${why}`);
    return { ok: false, error: why };
  } catch (e) {
    console.warn(`[sms] to ${maskPhone(toE164)} failed: ${e instanceof Error ? e.message : "request failed"}`);
    return { ok: false, error: "network" };
  }
}
