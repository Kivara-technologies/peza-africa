// CRM service: the only code that writes leads, identities, consent and suppressions.
// Used by the admin router now and by the agents later, so humans and agents follow the same rules.
import { sql } from "drizzle-orm";
import { one, rows, type Db } from "../lib/sql.js";
import { dedupeKey, identityHash, nameKey, normalizeIdentity } from "./identity.js";
import { scoreLead, QUALIFY_AT, type ScoreFactors } from "./scoring.js";
import type { AgentId, Channel, EvidenceType, LeadType, LifecycleStatus, Purpose } from "./types.js";

export type Actor = { type: "human"; id: string } | { type: "agent"; agent: AgentId } | { type: "system" };

const actorCols = (a: Actor) => ({
  type: a.type,
  id: a.type === "human" ? a.id : null,
  agent: a.type === "agent" ? a.agent : null,
});

export async function logActivity(db: Db, leadId: string, actor: Actor, activityType: string, summary: string, metadata: Record<string, unknown> = {}, channel: string | null = null) {
  const a = actorCols(actor);
  await db.execute(sql`insert into crm_activities (lead_id, actor_type, actor_id, actor_agent, activity_type, channel, summary, metadata)
    values (${leadId}, ${a.type}, ${a.id}, ${a.agent}, ${activityType}, ${channel}, ${summary.slice(0, 500)}, ${JSON.stringify(metadata)}::jsonb)`);
}

export interface LeadInput {
  leadType: LeadType; businessName?: string | null; contactName?: string | null; category?: string | null; description?: string | null;
  province?: string | null; district?: string | null; town?: string | null; website?: string | null; notes?: string | null;
  identities?: { channel: Channel; value: string }[];
  source: { sourceType: string; sourceName: string; sourceUrl?: string | null; collectionBasis: string; termsNote?: string | null };
}

/**
 * Create a lead, or attach the new source and identities to the existing one if it is a duplicate.
 * Repeated discovery of the same business never creates a second lead.
 */
export async function upsertLead(db: Db, input: LeadInput, actor: Actor): Promise<{ leadId: string; created: boolean }> {
  const identities = (input.identities ?? []).map((i) => ({ channel: i.channel, value: i.value.trim(), normalized: normalizeIdentity(i.channel, i.value) }));
  // An identity already on another lead means it's the same business.
  let leadId: string | null = null;
  for (const i of identities) {
    const hit = await one<{ leadId: string }>(db, sql`select lead_id as "leadId" from channel_identities where channel = ${i.channel} and normalized_value = ${i.normalized}`);
    if (hit) { leadId = hit.leadId; break; }
  }
  const key = dedupeKey({ ...input, country: "Zambia", identities });
  const nk = nameKey({ ...input, country: "Zambia" });
  if (!leadId && nk) {
    const hit = await one<{ id: string }>(db, sql`select id from crm_leads where name_key = ${nk} and lifecycle_status <> 'erased' order by created_at limit 1`);
    if (hit) leadId = hit.id;
  }
  const a = actorCols(actor);
  let created = false;
  if (!leadId) {
    const ins = await one<{ id: string }>(db, sql`
      insert into crm_leads (lead_type, business_name, contact_name, category, description, province, district, town, website, notes, dedupe_key, name_key, created_by, assigned_agent)
      values (${input.leadType}, ${input.businessName ?? null}, ${input.contactName ?? null}, ${input.category ?? null}, ${input.description ?? null},
        ${input.province ?? null}, ${input.district ?? null}, ${input.town ?? null}, ${input.website ?? null}, ${input.notes ?? null}, ${key}, ${nk}, ${a.id},
        ${a.agent === "hunter" ? "hunter" : null})
      on conflict (dedupe_key) do nothing returning id`);
    if (ins) { leadId = ins.id; created = true; }
    else leadId = (await one<{ id: string }>(db, sql`select id from crm_leads where dedupe_key = ${key}`))!.id;
  }
  if (!created) {
    // A buyer rediscovered as a seller (or vice versa) is both. Fill gaps, never overwrite what we know.
    await db.execute(sql`update crm_leads set lead_type = case when lead_type <> ${input.leadType} then 'both' else lead_type end,
      business_name = coalesce(business_name, ${input.businessName ?? null}), province = coalesce(province, ${input.province ?? null}),
      district = coalesce(district, ${input.district ?? null}), town = coalesce(town, ${input.town ?? null}), category = coalesce(category, ${input.category ?? null}),
      name_key = coalesce(name_key, ${nk}), updated_at = now()
      where id = ${leadId} and lifecycle_status <> 'erased'`);
  }
  await db.execute(sql`insert into lead_sources (lead_id, source_type, source_name, source_url, collection_basis, terms_note)
    values (${leadId}, ${input.source.sourceType}, ${input.source.sourceName}, ${input.source.sourceUrl ?? null}, ${input.source.collectionBasis}, ${input.source.termsNote ?? null})`);
  for (const [n, i] of identities.entries()) {
    await db.execute(sql`insert into channel_identities (lead_id, channel, value, normalized_value, is_primary)
      values (${leadId}, ${i.channel}, ${i.value}, ${i.normalized}, ${created && n === 0}) on conflict (channel, normalized_value) do nothing`);
  }
  await logActivity(db, leadId, actor, created ? "lead_created" : "source_added",
    created ? `Lead created from ${input.source.sourceName}` : `Duplicate discovery merged from ${input.source.sourceName}`,
    { identities: identities.length, sourceType: input.source.sourceType });
  return { leadId, created };
}

export async function recordScore(db: Db, leadId: string, factors: Partial<ScoreFactors>, actor: Actor) {
  const r = scoreLead(factors);
  const by = actor.type === "agent" ? actor.agent : actor.type;
  await db.execute(sql`insert into lead_scores (lead_id, score, confidence, factors, scoring_version, scored_by)
    values (${leadId}, ${r.score}, ${r.confidence}, ${JSON.stringify({ input: factors, breakdown: r.breakdown })}::jsonb, ${r.version}, ${by})`);
  // Promote research to qualified only; never demote or skip later stages.
  if (r.score >= QUALIFY_AT) await db.execute(sql`update crm_leads set lifecycle_status = 'qualified', updated_at = now() where id = ${leadId} and lifecycle_status = 'researched'`);
  await logActivity(db, leadId, actor, "score_recorded", `Scored ${r.score}/100 (${r.confidence} confidence)`, { score: r.score, version: r.version });
  return r;
}

const ORDER: LifecycleStatus[] = ["researched", "qualified", "contactable", "engaged", "registered", "activated", "transacting"];

/** Lifecycle moves forward only (or to a terminal state). 'transacting' requires a verified order. */
export async function setStatus(db: Db, leadId: string, to: LifecycleStatus, actor: Actor, note?: string, evidence?: { orderId?: number; profileId?: string }) {
  const lead = await one<{ status: LifecycleStatus; profileId: string | null }>(db, sql`select lifecycle_status as status, linked_profile_id as "profileId" from crm_leads where id = ${leadId}`);
  if (!lead) throw new Error("Lead not found");
  if (lead.status === "erased") throw new Error("This lead was erased");
  const terminal = ["disqualified", "suppressed"].includes(to);
  if (!terminal && ORDER.includes(lead.status) && ORDER.indexOf(to) < ORDER.indexOf(lead.status)) throw new Error(`Can't move a lead back from ${lead.status} to ${to}`);
  if (to === "registered" && !(evidence?.profileId ?? lead.profileId)) throw new Error("Registration needs a linked Peza account");
  if (to === "transacting") {
    if (!evidence?.orderId) throw new Error("A sale needs a verified order");
    // A sale is a delivered order (COD is paid on delivery) where this lead is the buyer or a seller on it.
    const ok = await one<{ n: number }>(db, sql`select count(*)::int as n from orders o
      where o.id = ${evidence.orderId} and o.status = 'delivered'
        and (o.user_id = ${lead.profileId} or exists (select 1 from order_items oi join products p on p.id = oi.product_id where oi.order_id = o.id and p.vendor_id = ${lead.profileId}))`);
    if (!ok?.n) throw new Error("That order isn't a delivered order for this lead's account");
  }
  await db.execute(sql`update crm_leads set lifecycle_status = ${to}, updated_at = now(),
    linked_profile_id = coalesce(${evidence?.profileId ?? null}::uuid, linked_profile_id),
    registered_at = case when ${to} = 'registered' then coalesce(registered_at, now()) else registered_at end,
    activated_at = case when ${to} = 'activated' then coalesce(activated_at, now()) else activated_at end,
    first_transaction_at = case when ${to} = 'transacting' then coalesce(first_transaction_at, now()) else first_transaction_at end
    where id = ${leadId}`);
  await logActivity(db, leadId, actor, "status_changed", `${lead.status} → ${to}${note ? `: ${note}` : ""}`, { from: lead.status, to, ...evidence });
}

export async function recordConsent(db: Db, input: {
  identityId: string; purpose: Purpose; status: "granted" | "revoked"; evidenceType: EvidenceType; evidenceReference?: string | null; wording?: string | null;
}, actor: Actor) {
  const id = await one<{ leadId: string; channel: Channel }>(db, sql`select lead_id as "leadId", channel from channel_identities where id = ${input.identityId}`);
  if (!id) throw new Error("Contact not found");
  const a = actorCols(actor);
  const row = await one<{ id: string }>(db, sql`insert into consent_records (lead_id, identity_id, channel, purpose, event_status, legal_basis, evidence_type, evidence_reference, wording, recorded_by, recorded_by_agent)
    values (${id.leadId}, ${input.identityId}, ${id.channel}, ${input.purpose}, ${input.status}, 'consent', ${input.evidenceType}, ${input.evidenceReference ?? null}, ${input.wording ?? null}, ${a.id}, ${a.agent})
    returning id`);
  if (input.status === "granted" && input.purpose === "marketing") {
    await db.execute(sql`update crm_leads set lifecycle_status = 'contactable', updated_at = now() where id = ${id.leadId} and lifecycle_status in ('researched','qualified')`);
  }
  await logActivity(db, id.leadId, actor, input.status === "granted" ? "consent_granted" : "consent_revoked", `${input.purpose} consent ${input.status} on ${id.channel}`, { evidenceType: input.evidenceType }, id.channel);
  return row!.id;
}

/** STOP / complaint: revoke marketing consent and add the identity to the global do-not-contact list. Immediate. */
export async function suppressIdentity(db: Db, identityId: string, reason: "opt_out" | "complaint" | "invalid" | "bounce" | "admin", actor: Actor, source = "admin") {
  const id = await one<{ leadId: string; channel: Channel; normalized: string }>(db, sql`select lead_id as "leadId", channel, normalized_value as normalized from channel_identities where id = ${identityId}`);
  if (!id) throw new Error("Contact not found");
  const a = actorCols(actor);
  await db.execute(sql`insert into contact_suppressions (channel, value_hash, reason, source, created_by)
    values (${id.channel}, ${identityHash(id.channel, id.normalized)}, ${reason}, ${source}, ${a.id}) on conflict (channel, value_hash) do nothing`);
  if (reason === "opt_out" || reason === "complaint") {
    await db.execute(sql`insert into consent_records (lead_id, identity_id, channel, purpose, event_status, legal_basis, evidence_type, evidence_reference, recorded_by, recorded_by_agent)
      values (${id.leadId}, ${identityId}, ${id.channel}, 'marketing', 'revoked', 'consent', 'user_request', ${source}, ${a.id}, ${a.agent})`);
  }
  if (reason === "invalid" || reason === "bounce") await db.execute(sql`update channel_identities set verification_status = 'invalid' where id = ${identityId}`);
  await logActivity(db, id.leadId, actor, "suppressed", `Contact suppressed (${reason})`, { reason }, id.channel);
}

/**
 * Data Protection Act erasure: suppress every identity (so they are never contacted again), then remove
 * personal details. The consent ledger and activity history keep no contact details, so they stay as proof.
 */
export async function eraseLead(db: Db, leadId: string, actor: Actor) {
  const ids = await rows<{ id: string; channel: Channel; normalized: string }>(db, sql`select id, channel, normalized_value as normalized from channel_identities where lead_id = ${leadId}`);
  for (const i of ids) {
    await db.execute(sql`insert into contact_suppressions (channel, value_hash, reason, source) values (${i.channel}, ${identityHash(i.channel, i.normalized)}, 'erasure', 'erasure_request')
      on conflict (channel, value_hash) do nothing`);
    await db.execute(sql`update channel_identities set value = 'erased', normalized_value = ${"erased:" + i.id}, verification_status = 'invalid' where id = ${i.id}`);
  }
  await db.execute(sql`update crm_leads set business_name = null, contact_name = null, description = null, website = null, notes = null, town = null,
    lifecycle_status = 'erased', erased_at = now(), dedupe_key = ${"erased:" + leadId}, name_key = null, updated_at = now() where id = ${leadId}`);
  await db.execute(sql`update lead_sources set source_url = null, terms_note = null where lead_id = ${leadId}`);
  await logActivity(db, leadId, actor, "erased", "Personal data erased on request; contacts kept on the do-not-contact list");
}
