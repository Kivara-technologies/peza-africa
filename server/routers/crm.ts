// Admin-only CRM and Revenue Engine control API. All writes go through server/revenue/crm.ts so humans
// and agents follow the same rules (dedupe, forward-only lifecycle, append-only consent, suppression).
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { sql } from "drizzle-orm";
import { router, adminProcedure } from "../trpc.js";
import { rows, one, likeEscape } from "../lib/sql.js";
import { limit } from "../lib/rateLimit.js";
import { IdentityError } from "../revenue/identity.js";
import { canContact } from "../revenue/policy.js";
import { queueStats } from "../revenue/queue.js";
import { scoreFactors } from "../revenue/scoring.js";
import { eraseLead, logActivity, recordConsent, recordScore, setStatus, suppressIdentity, upsertLead, type Actor } from "../revenue/crm.js";
import { agentId, channel, collectionBasis, evidenceType, leadType, lifecycleStatus, purpose, sourceType } from "../revenue/types.js";

const crmProcedure = adminProcedure.use(async ({ ctx, next }) => {
  const r = await one<{ ok: boolean }>(ctx.db, sql`select to_regclass('public.crm_leads') is not null as ok`);
  if (!r?.ok) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "The CRM isn't installed here yet (migration 0025)." });
  return next();
});

const me = (id: string): Actor => ({ type: "human", id });

/** Turn service errors (plain Error) into friendly BAD_REQUESTs; keep anything unexpected as a 500. */
async function run<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); }
  catch (e) {
    if (e instanceof TRPCError) throw e;
    if (e instanceof IdentityError || (e instanceof Error && /^(Lead|Contact|Can't|Registration|A sale|That order|This lead)/.test(e.message))) {
      throw new TRPCError({ code: "BAD_REQUEST", message: e.message });
    }
    throw e;
  }
}

const text = (max: number) => z.string().trim().max(max).optional().nullable();

export const crmRouter = router({
  overview: crmProcedure.query(async ({ ctx }) => {
    const [funnel] = await rows<Record<string, number>>(ctx.db, sql`select
      count(*)::int as total,
      count(*) filter (where lead_type in ('seller','both'))::int as sellers,
      count(*) filter (where lead_type in ('buyer','both'))::int as buyers,
      count(*) filter (where created_at >= now() - interval '1 day')::int as "researchedToday",
      count(*) filter (where lifecycle_status = 'qualified')::int as qualified,
      count(*) filter (where lifecycle_status = 'contactable')::int as contactable,
      count(*) filter (where lifecycle_status = 'engaged')::int as engaged,
      count(*) filter (where lifecycle_status = 'registered')::int as registered,
      count(*) filter (where lifecycle_status = 'activated')::int as activated,
      count(*) filter (where lifecycle_status = 'transacting')::int as transacting,
      count(*) filter (where lifecycle_status = 'suppressed')::int as suppressed
      from crm_leads where lifecycle_status <> 'erased'`);
    const byProvince = await rows<{ province: string | null; n: number }>(ctx.db, sql`select province, count(*)::int as n from crm_leads where lifecycle_status <> 'erased' group by 1 order by 2 desc`);
    const [compliance] = await rows<Record<string, number>>(ctx.db, sql`select
      (select count(*)::int from contact_suppressions) as suppressions,
      (select count(*)::int from consent_records where event_status = 'granted' and purpose = 'marketing') as "marketingOptIns",
      (select count(*)::int from outreach_attempts where status = 'blocked' and created_at >= now() - interval '7 days') as "blockedLast7d",
      (select count(*)::int from lead_sources where use_review_status = 'pending') as "sourcesToReview"`);
    const agents = await rows(ctx.db, sql`select agent, enabled, mode, daily_budget as "dailyBudget", updated_at::text as "updatedAt" from agent_settings order by agent`);
    return { funnel, byProvince, compliance, agents, queue: await queueStats(ctx.db) };
  }),

  listLeads: crmProcedure.input(z.object({
    type: leadType.optional(), status: lifecycleStatus.optional(), province: z.string().max(40).optional(),
    search: z.string().trim().max(100).optional(),
    limit: z.number().int().min(1).max(100).default(50), offset: z.number().int().min(0).max(100_000).default(0),
  }).default({ limit: 50, offset: 0 })).query(({ ctx, input }) => rows(ctx.db, sql`
    select l.id, l.lead_type as "leadType", l.lifecycle_status as status, l.business_name as "businessName", l.contact_name as "contactName",
      l.category, l.province, l.district, l.town, l.created_at::text as "createdAt",
      (select score from lead_scores s where s.lead_id = l.id order by scored_at desc limit 1) as score,
      (select count(*)::int from channel_identities ci where ci.lead_id = l.id) as "contacts"
    from crm_leads l
    where l.lifecycle_status <> 'erased'
      ${input.type ? sql`and l.lead_type = ${input.type}` : sql``}
      ${input.status ? sql`and l.lifecycle_status = ${input.status}` : sql``}
      ${input.province ? sql`and l.province = ${input.province}` : sql``}
      ${input.search ? sql`and (l.business_name ilike ${likeEscape(input.search)} or l.contact_name ilike ${likeEscape(input.search)} or l.category ilike ${likeEscape(input.search)})` : sql``}
    order by l.created_at desc limit ${input.limit} offset ${input.offset}`)),

  getLead: crmProcedure.input(z.object({ leadId: z.string().uuid() })).query(async ({ ctx, input }) => {
    const lead = await one(ctx.db, sql`select id, lead_type as "leadType", lifecycle_status as status, business_name as "businessName", contact_name as "contactName",
      category, description, country, province, district, town, website, notes, linked_profile_id as "linkedProfileId", assigned_agent as "assignedAgent",
      registered_at::text as "registeredAt", activated_at::text as "activatedAt", first_transaction_at::text as "firstTransactionAt", created_at::text as "createdAt"
      from crm_leads where id = ${input.leadId}`);
    if (!lead) throw new TRPCError({ code: "NOT_FOUND", message: "Lead not found" });
    const [sources, identities, scores, consent, activities, opportunities] = await Promise.all([
      rows(ctx.db, sql`select id, source_type as "sourceType", source_name as "sourceName", source_url as "sourceUrl", collection_basis as "collectionBasis", use_review_status as "reviewStatus", collected_at::text as "collectedAt" from lead_sources where lead_id = ${input.leadId} order by collected_at desc`),
      rows(ctx.db, sql`select id, channel, value, verification_status as "verificationStatus", is_primary as "isPrimary" from channel_identities where lead_id = ${input.leadId} order by is_primary desc, created_at`),
      rows(ctx.db, sql`select score, confidence, scoring_version as version, scored_by as "scoredBy", scored_at::text as "scoredAt" from lead_scores where lead_id = ${input.leadId} order by scored_at desc limit 10`),
      rows(ctx.db, sql`select id, identity_id as "identityId", channel, purpose, event_status as status, evidence_type as "evidenceType", captured_at::text as "capturedAt" from consent_records where lead_id = ${input.leadId} order by captured_at desc`),
      rows(ctx.db, sql`select activity_type as type, actor_type as "actorType", actor_agent as agent, channel, summary, created_at::text as "createdAt" from crm_activities where lead_id = ${input.leadId} order by created_at desc limit 100`),
      rows(ctx.db, sql`select id, kind, title, stage, estimated_value_ngwee as "estimatedValueNgwee", next_action as "nextAction", next_action_at::text as "nextActionAt" from sales_opportunities where lead_id = ${input.leadId} order by created_at desc`),
    ]);
    return { lead, sources, identities, scores, consent, activities, opportunities };
  }),

  createLead: crmProcedure.input(z.object({
    leadType, businessName: text(160), contactName: text(120), category: text(80), description: text(1000),
    province: text(40), district: text(60), town: text(60), website: text(300), notes: text(2000),
    identities: z.array(z.object({ channel, value: z.string().trim().min(1).max(300) })).max(10).default([]),
    source: z.object({ sourceType, sourceName: z.string().trim().min(2).max(160), sourceUrl: z.string().trim().url().max(500).optional().nullable(), collectionBasis, termsNote: text(500) }),
  })).mutation(async ({ ctx, input }) => {
    await limit(ctx.db, `crm:create:${ctx.user.id}`, 300, 60 * 60_000);
    return run(() => ctx.db.transaction((tx) => upsertLead(tx, input, me(ctx.user.id))));
  }),

  reviewSource: crmProcedure.input(z.object({ sourceId: z.string().uuid(), decision: z.enum(["approved", "rejected"]) })).mutation(async ({ ctx, input }) => {
    const s = await one<{ leadId: string }>(ctx.db, sql`update lead_sources set use_review_status = ${input.decision}, reviewed_by = ${ctx.user.id}, reviewed_at = now()
      where id = ${input.sourceId} returning lead_id as "leadId"`);
    if (!s) throw new TRPCError({ code: "NOT_FOUND", message: "Source not found" });
    await logActivity(ctx.db, s.leadId, me(ctx.user.id), "source_reviewed", `Source ${input.decision}`);
    return { ok: true };
  }),

  score: crmProcedure.input(z.object({ leadId: z.string().uuid(), factors: scoreFactors.partial() })).mutation(({ ctx, input }) =>
    run(() => ctx.db.transaction((tx) => recordScore(tx, input.leadId, input.factors, me(ctx.user.id))))),

  setStatus: crmProcedure.input(z.object({
    leadId: z.string().uuid(), status: lifecycleStatus.exclude(["erased"]), note: text(500),
    orderId: z.number().int().positive().optional(), profileId: z.string().uuid().optional(),
  })).mutation(({ ctx, input }) =>
    run(() => ctx.db.transaction((tx) => setStatus(tx, input.leadId, input.status, me(ctx.user.id), input.note ?? undefined, { orderId: input.orderId, profileId: input.profileId })))
      .then(() => ({ ok: true }))),

  recordConsent: crmProcedure.input(z.object({
    identityId: z.string().uuid(), purpose, status: z.enum(["granted", "revoked"]), evidenceType,
    evidenceReference: text(300), wording: text(1000),
  })).mutation(async ({ ctx, input }) => {
    try {
      const id = await ctx.db.transaction((tx) => recordConsent(tx, input, me(ctx.user.id)));
      return { id };
    } catch (e) {
      // The DB refuses a grant without opt-in evidence (consent_grant_requires_evidence).
      if (e instanceof Error && /consent_grant_requires_evidence/.test(e.message + String((e as { cause?: unknown }).cause ?? ""))) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "A consent grant needs opt-in evidence (form, keyword, signed form, call or double opt-in) and a reference." });
      }
      return run(() => Promise.reject(e));
    }
  }),

  suppress: crmProcedure.input(z.object({ identityId: z.string().uuid(), reason: z.enum(["opt_out", "complaint", "invalid", "bounce", "admin"]) })).mutation(({ ctx, input }) =>
    run(() => ctx.db.transaction((tx) => suppressIdentity(tx, input.identityId, input.reason, me(ctx.user.id)))).then(() => ({ ok: true }))),

  erase: crmProcedure.input(z.object({ leadId: z.string().uuid(), confirm: z.literal("ERASE") })).mutation(({ ctx, input }) =>
    run(() => ctx.db.transaction((tx) => eraseLead(tx, input.leadId, me(ctx.user.id)))).then(() => ({ ok: true }))),

  addNote: crmProcedure.input(z.object({ leadId: z.string().uuid(), note: z.string().trim().min(1).max(2000) })).mutation(async ({ ctx, input }) => {
    await logActivity(ctx.db, input.leadId, me(ctx.user.id), "note_added", input.note);
    return { ok: true };
  }),

  /** Explain whether we may contact this identity right now, and why not. */
  checkContact: crmProcedure.input(z.object({ identityId: z.string().uuid(), purpose, campaignId: z.string().uuid().optional() })).query(({ ctx, input }) =>
    canContact(ctx.db, input)),

  createOpportunity: crmProcedure.input(z.object({
    leadId: z.string().uuid(), kind: z.enum(["seller_onboarding", "buyer_purchase", "bulk_buyer", "partnership"]), title: z.string().trim().min(2).max(160),
    estimatedValueNgwee: z.number().int().min(0).max(1e13).optional(), nextAction: text(300), nextActionAt: z.string().datetime().optional(),
  })).mutation(async ({ ctx, input }) => {
    const r = await one<{ id: string }>(ctx.db, sql`insert into sales_opportunities (lead_id, kind, title, estimated_value_ngwee, owner_id, next_action, next_action_at)
      values (${input.leadId}, ${input.kind}, ${input.title}, ${input.estimatedValueNgwee ?? null}, ${ctx.user.id}, ${input.nextAction ?? null}, ${input.nextActionAt ?? null}) returning id`);
    await logActivity(ctx.db, input.leadId, me(ctx.user.id), "opportunity_changed", `Opportunity opened: ${input.title}`);
    return r!;
  }),

  // ── Campaigns: agents may draft; only an admin approves. ──
  listCampaigns: crmProcedure.query(({ ctx }) => rows(ctx.db, sql`select c.id, c.name, c.objective, c.channel, c.status, c.daily_cap as "dailyCap", c.pause_reason as "pauseReason",
      c.created_by_agent as "createdByAgent", c.approved_at::text as "approvedAt", c.created_at::text as "createdAt",
      (select count(*)::int from outreach_attempts a where a.campaign_id = c.id and a.sent_at is not null) as sent,
      (select count(*)::int from outreach_attempts a where a.campaign_id = c.id and a.status = 'replied') as replied,
      (select count(*)::int from outreach_attempts a where a.campaign_id = c.id and a.status = 'opted_out') as "optedOut"
    from outreach_campaigns c order by c.created_at desc limit 100`)),

  createCampaign: crmProcedure.input(z.object({
    name: z.string().trim().min(3).max(120), objective: z.enum(["seller_acquisition", "buyer_acquisition", "reactivation", "onboarding_followup"]),
    channel: z.enum(["whatsapp", "email", "facebook", "instagram", "tiktok"]), templateRef: z.string().trim().min(1).max(120),
    templateBody: z.string().trim().min(10).max(1024), dailyCap: z.number().int().min(1).max(5000).default(50),
    audience: z.record(z.string(), z.unknown()).default({}),
  })).mutation(async ({ ctx, input }) => {
    if (input.channel !== "email" && !/stop/i.test(input.templateBody)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Marketing messages must tell people how to opt out (for example: Reply STOP to opt out)." });
    }
    if (!/peza/i.test(input.templateBody)) throw new TRPCError({ code: "BAD_REQUEST", message: "Messages must say they come from Peza." });
    return one(ctx.db, sql`insert into outreach_campaigns (name, objective, channel, template_ref, template_body, daily_cap, audience, status, created_by)
      values (${input.name}, ${input.objective}, ${input.channel}, ${input.templateRef}, ${input.templateBody}, ${input.dailyCap}, ${JSON.stringify(input.audience)}::jsonb, 'pending_approval', ${ctx.user.id})
      returning id`);
  }),

  decideCampaign: crmProcedure.input(z.object({ campaignId: z.string().uuid(), decision: z.enum(["approved", "rejected", "paused"]), reason: text(300) })).mutation(async ({ ctx, input }) => {
    const r = await one<{ id: string }>(ctx.db, sql`update outreach_campaigns set status = ${input.decision}, pause_reason = ${input.reason ?? null}, updated_at = now(),
      approved_by = case when ${input.decision} = 'approved' then ${ctx.user.id}::uuid else approved_by end,
      approved_at = case when ${input.decision} = 'approved' then now() else approved_at end
      where id = ${input.campaignId} returning id`);
    if (!r) throw new TRPCError({ code: "NOT_FOUND", message: "Campaign not found" });
    await ctx.db.execute(sql`insert into admin_audit_log (actor_id, action, target_type, target_id, detail)
      values (${ctx.user.id}, ${"campaign_" + input.decision}, 'outreach_campaign', ${input.campaignId}, ${JSON.stringify({ reason: input.reason ?? null })}::jsonb)`);
    return { ok: true };
  }),

  // ── Agent controls: kill switch, shadow/live, budget. ──
  setAgent: crmProcedure.input(z.object({ agent: agentId, enabled: z.boolean(), mode: z.enum(["shadow", "live"]), dailyBudget: z.number().int().min(0).max(10_000) })).mutation(async ({ ctx, input }) => {
    await ctx.db.execute(sql`update agent_settings set enabled = ${input.enabled}, mode = ${input.mode}, daily_budget = ${input.dailyBudget}, updated_by = ${ctx.user.id}, updated_at = now() where agent = ${input.agent}`);
    return { ok: true };
  }),

  agentEvents: crmProcedure.input(z.object({ agent: agentId.optional(), level: z.enum(["info", "warn", "error"]).optional() }).default({})).query(({ ctx, input }) => rows(ctx.db, sql`
    select id, agent, event_type as "eventType", level, validation, lead_id as "leadId", detail, created_at::text as "createdAt" from agent_events
    where true ${input.agent ? sql`and agent = ${input.agent}` : sql``} ${input.level ? sql`and level = ${input.level}` : sql``}
    order by id desc limit 200`)),
});
