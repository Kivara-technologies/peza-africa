// Tells PEZA staff about a new seller application: in-app for admins, WhatsApp to the ops number
// (through the same retrying outbox as order alerts) and email when an email provider is set up.
// Best effort: a failure here must never block someone from applying.
import { eq } from "drizzle-orm";
import { db as defaultDb, schema } from "../../db/index.js";
import { enqueue, dispatchNow, TEMPLATES } from "./outbox.js";
import { normalizeZambianPhone, maskPhone } from "./phone.js";
import { getProvider } from "./whatsapp.js";

export interface ApplicationNotice { businessName: string; category: string; area: string; phone: string; method: "phone" | "email"; email: string | null }

export const applicationText = (a: ApplicationNotice) =>
  `New Peza seller application: ${a.businessName} (${a.category}) in ${a.area}. WhatsApp ${a.phone}. Review it in the admin console under Sellers.`;

async function sendEmail(a: ApplicationNotice, env: NodeJS.ProcessEnv): Promise<void> {
  const key = env.RESEND_API_KEY, to = env.PEZA_OPS_EMAIL;
  if (!key || !to) return;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: env.PEZA_EMAIL_FROM || "Peza <noreply@peza.africa>", to: [to], subject: `New seller application: ${a.businessName}`, text: `${applicationText(a)}\n\nSigned up by: ${a.method}${a.email ? ` (${a.email})` : ""}` }),
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) console.warn(`[sellerNotify] email failed: HTTP ${res.status}`);
}

export async function notifyApplication(a: ApplicationNotice, opts: { db?: typeof defaultDb; env?: NodeJS.ProcessEnv } = {}): Promise<void> {
  const db = opts.db ?? defaultDb, env = opts.env ?? process.env;
  try {
    const admins = await db.select({ id: schema.profiles.id }).from(schema.profiles).where(eq(schema.profiles.role, "admin"));
    if (admins.length) {
      await db.insert(schema.notifications).values(admins.map((u) => ({ userId: u.id, type: "seller", title: "New seller application", message: applicationText(a) })));
    }
    const ops = normalizeZambianPhone(env.PEZA_OPS_WHATSAPP);
    if (ops) {
      // Free text lands at once when the owner has messaged Peza in the last 24 hours; otherwise queue the
      // approved template, which the outbox retries.
      const sent = await getProvider().sendText(ops, applicationText(a)).catch(() => ({ ok: false as const }));
      if (!sent.ok) {
        await enqueue(db, [{ recipientRole: "ops", recipientPhone: ops, templateName: TEMPLATES.sellerApplication,
          templateParams: { params: [a.businessName, a.category, a.area, a.phone, a.email ?? "-"], fallbackText: applicationText(a) } }]);
      }
    } else {
      console.warn("[sellerNotify] PEZA_OPS_WHATSAPP is not set; no WhatsApp alert sent");
    }
    await Promise.allSettled([sendEmail(a, env), ops ? dispatchNow(2500) : Promise.resolve()]);
  } catch (e) {
    console.error(`[sellerNotify] failed for ${maskPhone(a.phone)}:`, e instanceof Error ? e.message : e);
  }
}
