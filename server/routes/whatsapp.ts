import { Hono } from "hono";
import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import { z } from "zod";
import { db, schema } from "../../db/index.js";
import { createMetaProvider, createInfobipProvider, type WhatsAppProvider } from "../lib/whatsapp.js";
import { normalizeZambianPhone, maskPhone } from "../lib/phone.js";
import { handleMessage, replyText, isAutoReply } from "../bot/engine.js";
import { dbStore, loadSession, saveSession, ensureWhatsAppProfile } from "../bot/store.js";

/** Verify Meta's X-Hub-Signature-256 over the RAW request body. */
export function verifyMetaSignature(rawBody: string, header: string | null | undefined, appSecret: string): boolean {
  if (!header || !header.startsWith("sha256=")) return false;
  const expected = Buffer.from(createHmac("sha256", appSecret).update(rawBody).digest("hex"), "utf8");
  const given = Buffer.from(header.slice("sha256=".length), "utf8");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const messageSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(5),
  type: z.string(),
  text: z.object({ body: z.string() }).optional(),
  interactive: z
    .object({
      button_reply: z.object({ id: z.string() }).passthrough().optional(),
      list_reply: z.object({ id: z.string() }).passthrough().optional(),
    })
    .passthrough()
    .optional(),
});
const webhookSchema = z.object({
  object: z.string(),
  entry: z.array(z.object({ changes: z.array(z.object({ value: z.object({ messages: z.array(messageSchema).optional() }).passthrough() }).passthrough()) }).passthrough()),
}).passthrough();

// Per-instance flood guard (serverless instances are short-lived, so this is a speed bump, not a quota).
const hits = new Map<string, number[]>();
export function rateLimited(key: string, now = Date.now(), limit = 20, windowMs = 60_000): boolean {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > limit;
}

export const whatsappRoutes = new Hono();

// Meta webhook verification handshake.
whatsappRoutes.get("/", (c) => {
  const expected = process.env.META_WA_VERIFY_TOKEN;
  if (!expected) return c.json({ error: "Webhook is not configured" }, 503);
  const mode = c.req.query("hub.mode");
  const token = c.req.query("hub.verify_token");
  const challenge = c.req.query("hub.challenge");
  if (mode === "subscribe" && token === expected && challenge) return c.text(challenge, 200);
  return c.json({ error: "Verification failed" }, 403);
});

whatsappRoutes.post("/", async (c) => {
  const appSecret = process.env.META_WA_APP_SECRET;
  if (!appSecret) return c.json({ error: "Webhook is not configured" }, 503);

  const raw = await c.req.text();
  if (!verifyMetaSignature(raw, c.req.header("x-hub-signature-256"), appSecret)) return c.json({ error: "Invalid signature" }, 401);

  let json: unknown;
  try { json = JSON.parse(raw); } catch { return c.json({ error: "Invalid JSON" }, 400); }
  const parsed = webhookSchema.safeParse(json);
  if (!parsed.success) return c.json({ error: "Unexpected payload" }, 400);

  // Always answer through Meta here, even while WHATSAPP_PROVIDER still points outbound alerts at Infobip.
  const provider = createMetaProvider();
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      for (const message of change.value.messages ?? []) {
        try {
          // A tapped button or list row carries the command in its id.
          const tapped = message.interactive?.button_reply?.id ?? message.interactive?.list_reply?.id;
          await processInbound(tapped ? { ...message, type: "text", text: { body: tapped } } : message, provider);
        } catch (e) {
          // Never let one bad message turn into a 500 (Meta would retry the whole batch).
          console.error(`[whatsapp] failed to process message from ${maskPhone(message.from)}:`, e instanceof Error ? e.message : e);
        }
      }
    }
  }
  // Delivery receipts, reactions etc. also land here: acknowledge everything valid.
  return c.json({ ok: true });
});

/** True when the request carries INFOBIP_WEBHOOK_SECRET: in x-webhook-secret, as a Basic auth password, or as ?secret=. */
export function infobipAuthorized(secret: string, header: string | undefined, authorization: string | undefined, query: string | undefined): boolean {
  const same = (given: string | undefined) => {
    if (!given) return false;
    const a = Buffer.from(given), b = Buffer.from(secret);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  let basic: string | undefined;
  if (authorization?.startsWith("Basic ")) {
    const decoded = Buffer.from(authorization.slice(6), "base64").toString("utf8");
    basic = decoded.includes(":") ? decoded.slice(decoded.indexOf(":") + 1) : decoded;
  }
  return same(header) || same(basic) || same(query);
}

const infobipSchema = z.object({
  results: z.array(z.object({
    messageId: z.string().min(1),
    from: z.string().min(5),
    message: z.object({ type: z.string().optional(), text: z.string().optional(), id: z.string().optional() }).passthrough().optional(),
  }).passthrough()).default([]),
}).passthrough();

// Infobip inbound WhatsApp (the +260 573 322 357 number). Same bot, same session store; replies go back through Infobip.
whatsappRoutes.post("/infobip", async (c) => {
  const secret = process.env.INFOBIP_WEBHOOK_SECRET;
  if (!secret) return c.json({ error: "Webhook is not configured" }, 503);
  if (!infobipAuthorized(secret, c.req.header("x-webhook-secret"), c.req.header("authorization"), c.req.query("secret"))) return c.json({ error: "Unauthorized" }, 401);

  const parsed = infobipSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Unexpected payload" }, 400);

  const provider = createInfobipProvider();
  for (const r of parsed.data.results) {
    const type = r.message?.type?.toUpperCase();
    // A tapped button or list row carries the command in its id.
    const tapped = type === "INTERACTIVE_BUTTON_REPLY" || type === "INTERACTIVE_LIST_REPLY";
    const text = tapped ? r.message?.id : r.message?.text;
    const isText = !type || type === "TEXT" || tapped;
    try {
      await processInbound({ id: r.messageId, from: r.from, type: isText && text != null ? "text" : (r.message?.type ?? "unknown").toLowerCase(), text: isText && text != null ? { body: text } : undefined }, provider);
    } catch (e) {
      console.error(`[whatsapp] infobip message from ${maskPhone(r.from)} failed:`, e instanceof Error ? e.message : e);
    }
  }
  return c.json({ ok: true });
});

async function processInbound(message: z.infer<typeof messageSchema>, provider: WhatsAppProvider) {
  const phone = normalizeZambianPhone(message.from.startsWith("+") ? message.from : `+${message.from}`) ?? `+${message.from.replace(/\D/g, "")}`;

  // Idempotency: a wamid we have already stored is a duplicate delivery.
  const inserted = await db.insert(schema.waMessages)
    .values({ wamid: message.id, phone, direction: "in", msgType: message.type, body: message.text?.body ?? null, raw: message as unknown as Record<string, unknown> })
    .onConflictDoNothing().returning({ wamid: schema.waMessages.wamid });
  if (!inserted.length) return;

  if (rateLimited(phone)) { console.warn(`[whatsapp] rate limited ${maskPhone(phone)}`); return; }

  if (message.type === "reaction" || (message.text && isAutoReply(message.text.body))) return;

  const session = await loadSession(phone);
  const reply = message.type === "text" && message.text
    ? await handleMessage(session, message.text.body, dbStore)
    : await handleMessage(session, "", dbStore);

  const profileId = await ensureWhatsAppProfile(phone);
  await saveSession(session, profileId);

  if (typeof reply !== "string" && provider.sendRich) {
    for (const card of reply.cards ?? []) {
      const result = await provider.sendRich(phone, card);
      if (!result.ok) console.warn(`[whatsapp] photo card to ${maskPhone(phone)} failed: ${result.error}`);
    }
  }
  let sent = typeof reply !== "string" && provider.sendRich ? await provider.sendRich(phone, reply) : undefined;
  if (sent && !sent.ok) console.warn(`[whatsapp] interactive reply to ${maskPhone(phone)} failed, sending text: ${sent.error}`);
  if (!sent?.ok) sent = await provider.sendText(phone, replyText(reply));
  // Tell the owner who is waiting. Free-form, so Meta delivers it only if that phone messaged Peza in the last 24 hours.
  const ops = process.env.PEZA_OPS_WHATSAPP;
  if (session.needsHuman && ops && normalizeZambianPhone(ops) !== phone) {
    const alert = await provider.sendText(ops, `Peza: a buyer needs you.\n${phone}\n"${(message.text?.body ?? `[${message.type}]`).slice(0, 300)}"`);
    if (!alert.ok) console.warn(`[whatsapp] owner alert failed: ${alert.error}`);
  }

  if (sent.ok) {
    await db.insert(schema.waMessages).values({ wamid: sent.messageId ?? `out:${randomUUID()}`, phone, direction: "out", msgType: "text", body: replyText(reply) }).onConflictDoNothing();
  } else {
    console.warn(`[whatsapp] reply to ${maskPhone(phone)} failed: ${sent.error}`);
  }
}
