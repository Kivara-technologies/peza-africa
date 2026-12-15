// Revenue Engine foundation against a real Postgres (PGlite) with every migration applied.
import { describe, it, expect, beforeAll } from "vitest";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { createTestDb } from "./pgliteDb.js";
import { appRouter } from "../router.js";
import { rows, one } from "../lib/sql.js";
import { enqueue, claim, complete, fail } from "../revenue/queue.js";
import { canContact } from "../revenue/policy.js";
import { validateModelOutput, agentSetting } from "../revenue/audit.js";
import { upsertLead } from "../revenue/crm.js";

type Db = Awaited<ReturnType<typeof createTestDb>>["db"];
let db: Db;
const users: Record<string, { id: string; role: string; name: string; email: string; phone: null; businessName: null }> = {};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const as = (who: string | null) => appRouter.createCaller({ user: who ? (users[who] as any) : null, db: db as any, ip: `t-${who ?? "anon"}` });
const lunchtime = new Date("2026-12-08T10:00:00Z");

const source = { sourceType: "business_website" as const, sourceName: "Shop website", collectionBasis: "public_business_information" as const };

beforeAll(async () => {
  ({ db } = await createTestDb());
  for (const [k, role] of [["admin", "admin"], ["seller", "vendor"], ["joe", "customer"]] as const) {
    const id = randomUUID();
    await db.execute(sql`insert into profiles (id, name, email, role) values (${id}, ${k}, ${k + "@example.test"}, ${role})`);
    users[k] = { id, role, name: k, email: `${k}@example.test`, phone: null, businessName: null };
  }
}, 60_000);

describe("revenue engine foundation", () => {
  let leadId = "", identityId = "";

  it("is admin-only", async () => {
    await expect(as(null).crm.overview()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(as("joe").crm.overview()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(as("seller").crm.listLeads()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("never duplicates a lead on repeated discovery, and merges buyer+seller", async () => {
    const a = await as("admin").crm.createLead({ leadType: "seller", businessName: "Mwila Hardware", province: "Copperbelt", district: "Kitwe", identities: [{ channel: "whatsapp", value: "0977123456" }], source });
    const b = await as("admin").crm.createLead({ leadType: "buyer", businessName: "Mwila Hardware Ltd", identities: [{ channel: "phone", value: "+260977123456" }], source: { ...source, sourceName: "Directory" } });
    expect(a.created).toBe(true);
    expect(b).toEqual({ leadId: a.leadId, created: false });
    const c = await as("admin").crm.createLead({ leadType: "seller", businessName: "mwila hardware", district: "kitwe", source }); // no contact, same name+place
    expect(c.leadId).toBe(a.leadId);
    leadId = a.leadId;
    const lead = await as("admin").crm.getLead({ leadId });
    expect(lead.lead).toMatchObject({ leadType: "both" });
    expect(lead.sources).toHaveLength(3);
    identityId = (lead.identities[0] as { id: string }).id;
  });

  it("qualifies on score but a public number is never permission to contact", async () => {
    const r = await as("admin").crm.score({ leadId, factors: { verifiedActiveBusiness: true, relevantCategory: true, clearOffering: true, locationKnown: true } });
    expect(r.score).toBe(65);
    expect((await as("admin").crm.getLead({ leadId })).lead).toMatchObject({ status: "qualified" });
    expect(await canContact(db, { identityId, purpose: "marketing", now: lunchtime })).toEqual({ ok: false, reason: "no_consent" });
  });

  it("refuses a consent grant without opt-in evidence (DB-enforced)", async () => {
    await expect(as("admin").crm.recordConsent({ identityId, purpose: "marketing", status: "granted", evidenceType: "admin_record", evidenceReference: "said yes" }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(as("admin").crm.recordConsent({ identityId, purpose: "marketing", status: "granted", evidenceType: "inbound_keyword" }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("evidenced opt-in makes the lead contactable; STOP suppresses immediately and permanently", async () => {
    await as("admin").crm.recordConsent({ identityId, purpose: "marketing", status: "granted", evidenceType: "inbound_keyword", evidenceReference: "wamid.HBg1", wording: "Reply JOIN to hear from Peza" });
    expect((await as("admin").crm.getLead({ leadId })).lead).toMatchObject({ status: "contactable" });
    expect(await canContact(db, { identityId, purpose: "marketing", now: lunchtime })).toMatchObject({ ok: true });

    await as("admin").crm.suppress({ identityId, reason: "opt_out" });
    expect(await canContact(db, { identityId, purpose: "marketing", now: lunchtime })).toEqual({ ok: false, reason: "suppressed" });
    // Even a fresh grant can't override the do-not-contact list.
    await as("admin").crm.recordConsent({ identityId, purpose: "marketing", status: "granted", evidenceType: "web_form", evidenceReference: "form-9" });
    expect(await canContact(db, { identityId, purpose: "marketing", now: lunchtime })).toEqual({ ok: false, reason: "suppressed" });
  });

  it("keeps the consent ledger append-only", async () => {
    await expect(db.execute(sql`update consent_records set event_status = 'granted'`)).rejects.toThrow();
    await expect(db.execute(sql`delete from consent_records`)).rejects.toThrow();
  });

  it("moves the lifecycle forward only and never reports a registration as a sale", async () => {
    await expect(as("admin").crm.setStatus({ leadId, status: "registered" })).rejects.toMatchObject({ code: "BAD_REQUEST" }); // no account linked
    await as("admin").crm.setStatus({ leadId, status: "registered", profileId: users.seller.id });
    await expect(as("admin").crm.setStatus({ leadId, status: "qualified" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(as("admin").crm.setStatus({ leadId, status: "transacting" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(as("admin").crm.setStatus({ leadId, status: "transacting", orderId: 999999 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const o = await as("admin").crm.overview();
    expect(o.funnel).toMatchObject({ registered: 1, transacting: 0 });
  });

  it("only approved campaigns can be used, and messages must identify Peza and offer STOP", async () => {
    await expect(as("admin").crm.createCampaign({ name: "Kitwe sellers", objective: "seller_acquisition", channel: "whatsapp", templateRef: "seller_intro_v1", templateBody: "Hello! Sell on our marketplace today." }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    const c = (await as("admin").crm.createCampaign({ name: "Kitwe sellers", objective: "seller_acquisition", channel: "whatsapp", templateRef: "seller_intro_v1", templateBody: "Hello from Peza! Want more buyers? Reply STOP to opt out.", dailyCap: 1 })) as { id: string };
    const lead2 = await upsertLead(db, { leadType: "seller", businessName: "Chanda Fabrics", identities: [{ channel: "whatsapp", value: "0966555444" }], source }, { type: "system" });
    const [ident] = await rows<{ id: string }>(db, sql`select id from channel_identities where lead_id = ${lead2.leadId}`);
    await as("admin").crm.recordConsent({ identityId: ident.id, purpose: "marketing", status: "granted", evidenceType: "web_form", evidenceReference: "form-1" });
    expect(await canContact(db, { identityId: ident.id, purpose: "marketing", campaignId: c.id, now: lunchtime })).toEqual({ ok: false, reason: "campaign_not_approved" });
    await as("admin").crm.decideCampaign({ campaignId: c.id, decision: "approved" });
    expect(await canContact(db, { identityId: ident.id, purpose: "marketing", campaignId: c.id, now: lunchtime })).toMatchObject({ ok: true });
    // A sent marketing attempt without its consent row is refused by the database.
    await expect(db.execute(sql`insert into outreach_attempts (lead_id, identity_id, channel, purpose, idempotency_key, status, sent_at)
      values (${lead2.leadId}, ${ident.id}, 'whatsapp', 'marketing', 'k-no-consent', 'sent', now())`)).rejects.toThrow();
  });

  it("erasure removes personal data but keeps the person on the do-not-contact list", async () => {
    const l = await upsertLead(db, { leadType: "buyer", contactName: "Bwalya", identities: [{ channel: "email", value: "bwalya@example.test" }], source }, { type: "system" });
    await as("admin").crm.erase({ leadId: l.leadId, confirm: "ERASE" });
    const row = await one<{ name: string | null; status: string }>(db, sql`select contact_name as name, lifecycle_status as status from crm_leads where id = ${l.leadId}`);
    expect(row).toEqual({ name: null, status: "erased" });
    // Rediscovered later: a new lead may exist, but it's suppressed.
    const again = await upsertLead(db, { leadType: "buyer", contactName: "Bwalya", identities: [{ channel: "email", value: "BWALYA@example.test" }], source }, { type: "system" });
    const [ident] = await rows<{ id: string }>(db, sql`select id from channel_identities where lead_id = ${again.leadId}`);
    expect(await canContact(db, { identityId: ident.id, purpose: "marketing", now: lunchtime })).toEqual({ ok: false, reason: "suppressed" });
  });
});

describe("agent queue", () => {
  it("enqueues idempotently and never lets two workers claim the same task", async () => {
    const a = await enqueue(db, { agent: "hunter", taskType: "research_district", idempotencyKey: "hunter:2026-12-08:kitwe", payload: { district: "Kitwe" } });
    const b = await enqueue(db, { agent: "hunter", taskType: "research_district", idempotencyKey: "hunter:2026-12-08:kitwe" });
    expect(b).toEqual({ id: a.id, created: false });
    for (let i = 0; i < 4; i++) await enqueue(db, { agent: "hunter", taskType: "research_district", idempotencyKey: `hunter:x:${i}` });
    const [w1, w2] = await Promise.all([claim(db, "hunter", 3, { workerId: "w1" }), claim(db, "hunter", 3, { workerId: "w2" })]);
    const ids = [...w1, ...w2].map((t) => t.id);
    expect(ids.length).toBe(5);
    expect(new Set(ids).size).toBe(5);
    expect(await claim(db, "hunter", 10)).toHaveLength(0);
  });

  it("retries with backoff, dead-letters, and recovers expired leases", async () => {
    const { id } = await enqueue(db, { agent: "closer", taskType: "follow_up", idempotencyKey: "closer:1", maxAttempts: 2 });
    let [t] = await claim(db, "closer", 1);
    expect(await fail(db, t, "provider timeout")).toBe("retry");
    expect(await claim(db, "closer", 1)).toHaveLength(0); // backing off
    [t] = await claim(db, "closer", 1, { now: new Date(Date.now() + 3600_000) });
    expect(t.attempts).toBe(2);
    expect(await fail(db, t, "provider timeout")).toBe("dead");

    await enqueue(db, { agent: "ambassador", taskType: "reply", idempotencyKey: "amb:1" });
    const [held] = await claim(db, "ambassador", 1, { leaseSeconds: 30 });
    const [recovered] = await claim(db, "ambassador", 1, { now: new Date(Date.now() + 60_000) }); // worker died
    expect(recovered.id).toBe(held.id);
    await complete(db, recovered.id, { ok: true });
    const done = await one<{ status: string }>(db, sql`select status from agent_tasks where id = ${recovered.id}`);
    expect(done?.status).toBe("done");
    expect((await one<{ status: string }>(db, sql`select status from agent_tasks where id = ${id}`))?.status).toBe("dead");
  });

  it("validates model output before anything acts on it, and logs both outcomes append-only", async () => {
    const schema = z.object({ businessName: z.string().min(2), leadType: z.enum(["seller", "buyer"]) });
    const ok = await validateModelOutput(db, schema, '```json\n{"businessName":"Zed Agro","leadType":"seller"}\n```', { agent: "hunter", promptVersion: "p1" });
    const bad = await validateModelOutput(db, schema, '{"businessName":"Z","leadType":"wholesaler"}', { agent: "hunter", promptVersion: "p1" });
    const off = await validateModelOutput(db, schema, null, { agent: "hunter", promptVersion: "p1" });
    expect(ok).toEqual({ ok: true, data: { businessName: "Zed Agro", leadType: "seller" } });
    expect(bad.ok).toBe(false);
    expect(off).toEqual({ ok: false, error: "model_unavailable" });
    const ev = await rows<{ validation: string }>(db, sql`select validation from agent_events where event_type = 'model_output' order by id`);
    expect(ev.map((e) => e.validation)).toEqual(["passed", "rejected", "rejected"]);
    await expect(db.execute(sql`delete from agent_events`)).rejects.toThrow();
  });

  it("agents start disabled in shadow mode until an admin turns them on", async () => {
    expect(await agentSetting(db, "hunter")).toEqual({ enabled: false, mode: "shadow", dailyBudget: 1000 });
    await as("admin").crm.setAgent({ agent: "hunter", enabled: true, mode: "shadow", dailyBudget: 1000 });
    expect((await agentSetting(db, "hunter")).enabled).toBe(true);
    await expect(as("joe").crm.setAgent({ agent: "hunter", enabled: true, mode: "live", dailyBudget: 1000 })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
