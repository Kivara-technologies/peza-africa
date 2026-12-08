// Consent and communications policy. This is code, not a model: no AI output can override it.
// Every outbound message must get { ok: true } from canContact() first, and the consent id it returns is
// stored on the outreach_attempts row (the DB refuses a sent marketing attempt without one).
import { sql } from "drizzle-orm";
import { one, rows, type Db } from "../lib/sql.js";
import { identityHash } from "./identity.js";
import { OPT_IN_EVIDENCE, type Channel, type Purpose } from "./types.js";

export interface ConsentRow {
  id: string; eventStatus: "granted" | "revoked"; purpose: Purpose; legalBasis: string;
  evidenceType: string; evidenceReference: string | null;
}

export type Decision = { ok: true; consentId: string | null } | { ok: false; reason: BlockReason };
export type BlockReason =
  | "suppressed" | "no_consent" | "consent_revoked" | "consent_without_evidence" | "identity_invalid"
  | "quiet_hours" | "frequency_cap" | "campaign_not_approved" | "campaign_cap_reached" | "lead_not_contactable";

/** Lusaka (UTC+2, no DST) business hours for marketing: 08:00–19:59. */
export function withinContactHours(now: Date): boolean {
  const h = (now.getUTCHours() + 2) % 24;
  return h >= 8 && h < 20;
}

export const FREQUENCY = { minDaysBetween: 7, maxPer30Days: 3 };

/** Pure decision, given everything already loaded. Order matters: the strongest block wins. */
export function decide(i: {
  purpose: Purpose; suppressed: boolean; identityStatus: string; leadStatus: string;
  latestConsent: ConsentRow | null; now: Date;
  lastSentAt: Date | null; sentLast30Days: number;
  campaign?: { status: string; sentToday: number; dailyCap: number } | null;
}): Decision {
  if (i.suppressed) return { ok: false, reason: "suppressed" };
  if (i.identityStatus === "invalid") return { ok: false, reason: "identity_invalid" };
  if (["suppressed", "erased", "disqualified"].includes(i.leadStatus)) return { ok: false, reason: "lead_not_contactable" };
  if (i.campaign) {
    if (!["approved", "active"].includes(i.campaign.status)) return { ok: false, reason: "campaign_not_approved" };
    if (i.campaign.sentToday >= i.campaign.dailyCap) return { ok: false, reason: "campaign_cap_reached" };
  }
  // Transactional messages (order updates) are governed by the existing outbox, not by marketing consent.
  if (i.purpose === "transactional") return { ok: true, consentId: null };
  const c = i.latestConsent;
  if (!c) return { ok: false, reason: "no_consent" };
  if (c.eventStatus === "revoked") return { ok: false, reason: "consent_revoked" };
  if (c.legalBasis !== "consent" || !c.evidenceReference?.trim() || !(OPT_IN_EVIDENCE as readonly string[]).includes(c.evidenceType)) {
    return { ok: false, reason: "consent_without_evidence" };
  }
  if (i.purpose === "marketing") {
    if (!withinContactHours(i.now)) return { ok: false, reason: "quiet_hours" };
    if (i.lastSentAt && i.now.getTime() - i.lastSentAt.getTime() < FREQUENCY.minDaysBetween * 86_400_000) return { ok: false, reason: "frequency_cap" };
    if (i.sentLast30Days >= FREQUENCY.maxPer30Days) return { ok: false, reason: "frequency_cap" };
  }
  return { ok: true, consentId: c.id };
}

export async function isSuppressed(db: Db, ch: Channel, normalized: string): Promise<boolean> {
  const r = await one<{ n: number }>(db, sql`select count(*)::int as n from contact_suppressions
    where value_hash in (${identityHash(ch, normalized)}, ${identityHash("all", normalized)})`);
  return (r?.n ?? 0) > 0;
}

export async function latestConsent(db: Db, identityId: string, ch: Channel, p: Purpose): Promise<ConsentRow | null> {
  return (await one<ConsentRow>(db, sql`select id, event_status as "eventStatus", purpose, legal_basis as "legalBasis",
      evidence_type as "evidenceType", evidence_reference as "evidenceReference"
    from consent_records where identity_id = ${identityId} and channel = ${ch} and purpose = ${p}
    order by captured_at desc, created_at desc limit 1`)) ?? null;
}

/** Load state and decide. The single entry point every agent and adapter must use before sending. */
export async function canContact(db: Db, input: { identityId: string; purpose: Purpose; campaignId?: string | null; now?: Date }): Promise<Decision> {
  const now = input.now ?? new Date();
  const id = await one<{ channel: Channel; normalized: string; status: string; leadStatus: string }>(db, sql`
    select ci.channel, ci.normalized_value as normalized, ci.verification_status as status, l.lifecycle_status as "leadStatus"
    from channel_identities ci join crm_leads l on l.id = ci.lead_id where ci.id = ${input.identityId}`);
  if (!id) return { ok: false, reason: "identity_invalid" };
  const [hist] = await rows<{ last: string | null; n30: number }>(db, sql`
    select max(sent_at)::text as last, count(*) filter (where sent_at > ${new Date(now.getTime() - 30 * 86_400_000).toISOString()}::timestamptz)::int as n30
    from outreach_attempts where identity_id = ${input.identityId} and purpose = 'marketing' and sent_at is not null`);
  let campaign: { status: string; sentToday: number; dailyCap: number } | null = null;
  if (input.campaignId) {
    const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 2 * 3_600_000).toISOString();
    campaign = (await one<{ status: string; sentToday: number; dailyCap: number }>(db, sql`
      select c.status, c.daily_cap as "dailyCap",
        (select count(*)::int from outreach_attempts a where a.campaign_id = c.id and a.sent_at >= ${dayStart}::timestamptz) as "sentToday"
      from outreach_campaigns c where c.id = ${input.campaignId}`)) ?? { status: "missing", sentToday: 0, dailyCap: 0 };
  }
  return decide({
    purpose: input.purpose,
    suppressed: await isSuppressed(db, id.channel, id.normalized),
    identityStatus: id.status, leadStatus: id.leadStatus,
    latestConsent: await latestConsent(db, input.identityId, id.channel, input.purpose),
    now, lastSentAt: hist?.last ? new Date(hist.last) : null, sentLast30Days: hist?.n30 ?? 0, campaign,
  });
}

/** Words that mean "stop contacting me" in English and common Zambian usage. */
const STOP_WORDS = /^\s*(stop|unsubscribe|opt[\s-]?out|cancel|end|quit|remove me|leka|siya|lekeni|ndasiya)\s*[.!]*\s*$/i;
export const isStopMessage = (text: string | null | undefined) => !!text && STOP_WORDS.test(text);
