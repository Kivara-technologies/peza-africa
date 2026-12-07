import { createHash } from "node:crypto";
import { parsePhoneNumberFromString } from "libphonenumber-js";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { sql, type SQL } from "drizzle-orm";
import { router, protectedProcedure } from "../trpc.js";
import { isMarketingConsentEligible } from "../crm/consent.js";

const adminProcedure = protectedProcedure.use(({ ctx, next }) => {
 if (ctx.user.role !== "admin") throw new TRPCError({ code: "FORBIDDEN", message: "Admin account required" });
 return next();
});
type DbLike = { execute: (query: SQL) => Promise<unknown> };
async function rows<T>(db: DbLike, query: SQL): Promise<T[]> { return (await db.execute(query)) as unknown as T[]; }
const channel = z.enum(["whatsapp","phone","email","facebook","instagram","tiktok","website"]);
const leadType = z.enum(["seller","buyer","both"]);
const evidenceType = z.enum(["web_form","double_opt_in","inbound_keyword","signed_form","recorded_call","api_callback","user_request","admin_record","other"]);
const page = { limit: z.number().int().min(1).max(100).default(50), offset: z.number().int().min(0).max(100000).default(0) };

function normalizeIdentity(kind: z.infer<typeof channel>, value: string): string {
 const trimmed = value.trim();
 if (kind === "email") {
  if (!z.string().email().safeParse(trimmed).success) throw new TRPCError({ code: "BAD_REQUEST", message: "Enter a valid email address" });
  return trimmed.toLowerCase();
 }
 if (kind === "phone" || kind === "whatsapp") {
  const parsed = parsePhoneNumberFromString(trimmed, "ZM");
  if (!parsed?.isValid()) throw new TRPCError({ code: "BAD_REQUEST", message: "Enter a valid phone number" });
  return parsed.number;
 }
 return trimmed.toLowerCase().replace(/^@/, "");
}
function makeDedupeKey(input: { businessName?: string; country: string; province?: string; town?: string; website?: string; identities: { channel: z.infer<typeof channel>; normalized: string }[] }) {
 const strongest = input.identities.find((i) => ["email","phone","whatsapp"].includes(i.channel));
 const basis = strongest ? `${strongest.channel}:${strongest.normalized}` : [input.businessName?.trim().toLowerCase() ?? "",input.country.toLowerCase(),input.province?.trim().toLowerCase() ?? "",input.town?.trim().toLowerCase() ?? "",input.website?.trim().toLowerCase() ?? ""].join("|");
 return createHash("sha256").update(basis).digest("hex");
}

export const crmRouter = router({
 overview: adminProcedure.query(async ({ ctx }) => {
  const [r] = await rows<Record<string, number>>(ctx.db, sql`
   select (select count(*)::int from crm_leads) as total,
    (select count(*)::int from crm_leads where lead_type in ('seller','both')) as sellers,
    (select count(*)::int from crm_leads where lead_type in ('buyer','both')) as buyers,
    (select count(*)::int from crm_leads where lifecycle_status='qualified') as qualified,
    (select count(*)::int from crm_leads where lifecycle_status='contactable') as contactable,
    (select count(*)::int from crm_leads where lifecycle_status='converted') as converted,
    (select count(*)::int from sales_opportunities where stage not in ('won','lost')) as open_opportunities
  `);
  return r ?? { total:0,sellers:0,buyers:0,qualified:0,contactable:0,converted:0,open_opportunities:0 };
 }),
 listLeads: adminProcedure.input(z.object({ ...page, type: leadType.optional(), status: z.enum(["researched","qualified","contactable","engaged","converted","disqualified","suppressed"]).optional(), search: z.string().trim().max(100).optional() })).query(async ({ ctx,input }) => {
  const typeFilter = input.type ? sql`and l.lead_type=${input.type}` : sql``;
  const statusFilter = input.status ? sql`and l.lifecycle_status=${input.status}` : sql``;
  const term = input.search ? `%${input.search.replace(/[%_\\\\]/g,"\\\\$&")}%` : null;
  const searchFilter = term ? sql`and (l.business_name ilike ${term} or l.contact_name ilike ${term} or l.category ilike ${term} or exists(select 1 from channel_identities ci where ci.lead_id=l.id and ci.normalized_value ilike ${term}))` : sql``;
  return rows(ctx.db,sql`
   select l.id,l.lead_type as "leadType",l.lifecycle_status as status,l.business_name as "businessName",l.contact_name as "contactName",
    l.category,l.country,l.province,l.district,l.town,l.website,l.created_at as "createdAt",l.updated_at as "updatedAt",
    (select count(*)::int from lead_sources s where s.lead_id=l.id) as "sourceCount",
    (select count(*)::int from channel_identities ci where ci.lead_id=l.id) as "identityCount",
    (select score::float8 from lead_scores ls where ls.lead_id=l.id order by scored_at desc limit 1) as score
   from crm_leads l where true ${typeFilter} ${statusFilter} ${searchFilter}
   order by l.created_at desc limit ${input.limit} offset ${input.offset}
  `);
 }),
  getLead: adminProcedure.input(z.object({ leadId: z.string().uuid() })).query(async ({ ctx, input }) => {
    const [lead] = await rows(ctx.db, sql`select id,lead_type as "leadType",lifecycle_status as status,business_name as "businessName",
      contact_name as "contactName",category,description,country,province,district,town,website,notes,
      created_at as "createdAt",updated_at as "updatedAt" from crm_leads where id=${input.leadId}`);
    if (!lead) throw new TRPCError({ code: "NOT_FOUND", message: "Lead not found" });
    const sources = await rows(ctx.db, sql`select id,source_type as "sourceType",source_name as "sourceName",source_url as "sourceUrl",
      collection_basis as "collectionBasis",terms_note as "termsNote",use_review_status as "useReviewStatus",collected_at as "collectedAt"
      from lead_sources where lead_id=${input.leadId} order by collected_at desc`);
    const identities = await rows(ctx.db, sql`select id,channel,value,normalized_value as "normalizedValue",is_primary as "isPrimary",
      verification_status as "verificationStatus",created_at as "createdAt" from channel_identities where lead_id=${input.leadId} order by is_primary desc,created_at`);
    const consents = await rows(ctx.db, sql`select id,identity_id as "identityId",channel,purpose,event_status as status,legal_basis as "legalBasis",
      evidence_type as "evidenceType",evidence_reference as "evidenceReference",captured_at as "capturedAt"
      from consent_records where lead_id=${input.leadId} order by captured_at desc,id desc limit 100`);
    const scores = await rows(ctx.db, sql`select id,score::float8 as score,confidence,factors,scoring_version as "scoringVersion",scored_at as "scoredAt"
      from lead_scores where lead_id=${input.leadId} order by scored_at desc limit 20`);
    const activities = await rows(ctx.db, sql`select id,actor_type as "actorType",activity_type as "activityType",channel,summary,metadata,created_at as "createdAt"
      from crm_activities where lead_id=${input.leadId} order by created_at desc limit 100`);
    const opportunities = await rows(ctx.db, sql`select id,title,stage,estimated_value::float8 as "estimatedValue",currency,next_action_at as "nextActionAt",
      created_at as "createdAt",updated_at as "updatedAt" from sales_opportunities where lead_id=${input.leadId} order by created_at desc`);
    return { lead, sources, identities, consents, scores, activities, opportunities };
  }),

 createLead: adminProcedure.input(z.object({
  leadType,businessName:z.string().trim().max(200).optional(),contactName:z.string().trim().max(160).optional(),
  category:z.string().trim().max(120).optional(),description:z.string().trim().max(1000).optional(),
  country:z.string().trim().min(2).max(80).default("Zambia"),province:z.string().trim().max(100).optional(),
  district:z.string().trim().max(100).optional(),town:z.string().trim().max(100).optional(),
  website:z.string().url().max(500).optional(),notes:z.string().trim().max(1000).optional(),
  identities:z.array(z.object({channel,value:z.string().trim().min(2).max(320),primary:z.boolean().default(false)})).max(10).default([]),
  source:z.object({type:z.enum(["public_directory","business_website","social_profile","referral","inbound","manual","marketplace","partner","other"]),
   name:z.string().trim().min(2).max(160),url:z.string().url().max(1000).optional(),
   collectionBasis:z.enum(["public_business_information","user_provided","referral","consented","manual_research","other"]),
   termsNote:z.string().trim().max(1000).optional()}),
 }).refine((v)=>!!v.businessName || !!v.website || v.identities.length>0,{message:"A business name, website or contact identity is required"})).mutation(async ({ctx,input})=>{
  const identities=input.identities.map(i=>({...i,normalized:normalizeIdentity(i.channel,i.value)}));
  const key=makeDedupeKey({...input,identities});
  return ctx.db.transaction(async tx=>{
   for(const identity of identities){
    const existing=await rows<{leadId:string}>(tx,sql`select lead_id as "leadId" from channel_identities where channel=${identity.channel} and normalized_value=${identity.normalized} limit 1`);
    if(existing.length) throw new TRPCError({code:"CONFLICT",message:"This contact identity is already linked to a CRM lead"});
   }
   const [lead]=await rows<{id:string}>(tx,sql`
    insert into crm_leads(lead_type,business_name,contact_name,category,description,country,province,district,town,website,notes,dedupe_key,created_by)
    values(${input.leadType},${input.businessName??null},${input.contactName??null},${input.category??null},${input.description??null},
     ${input.country},${input.province??null},${input.district??null},${input.town??null},${input.website??null},${input.notes??null},${key},${ctx.user.id})
    on conflict(dedupe_key) do nothing returning id`);
   if(!lead) throw new TRPCError({code:"CONFLICT",message:"A matching lead already exists"});
   const [source]=await rows<{id:string}>(tx,sql`insert into lead_sources(lead_id,source_type,source_name,source_url,collection_basis,terms_note)
    values(${lead.id},${input.source.type},${input.source.name},${input.source.url??null},${input.source.collectionBasis},${input.source.termsNote??null}) returning id`);
   for(const i of identities) await tx.execute(sql`insert into channel_identities(lead_id,channel,value,normalized_value,is_primary)
    values(${lead.id},${i.channel},${i.value},${i.normalized},${i.primary})`);
   await tx.execute(sql`insert into crm_activities(lead_id,actor_type,actor_id,activity_type,summary,metadata)
    values(${lead.id},'human',${ctx.user.id},'lead_created','Lead created in CRM',${JSON.stringify({sourceId:source.id,identityCount:identities.length})}::jsonb)`);
   return {id:lead.id,created:true};
  });
 }),
 reviewSource: adminProcedure.input(z.object({sourceId:z.string().uuid(),decision:z.enum(["approved","rejected"])})).mutation(async ({ctx,input})=>{
  const [r]=await rows<{id:string;leadId:string}>(ctx.db,sql`update lead_sources set use_review_status=${input.decision},reviewed_by=${ctx.user.id},reviewed_at=now() where id=${input.sourceId} returning id,lead_id as "leadId"`);
  if(!r) throw new TRPCError({code:"NOT_FOUND",message:"Lead source not found"});
  await ctx.db.execute(sql`insert into crm_activities(lead_id,actor_type,actor_id,activity_type,summary,metadata)
   values(${r.leadId},'human',${ctx.user.id},'source_added',${`Source use review: ${input.decision}`},${JSON.stringify({sourceId:r.id,decision:input.decision})}::jsonb)`);
  return {reviewed:true};
 }),
 updateLeadStatus: adminProcedure.input(z.object({leadId:z.string().uuid(),status:z.enum(["researched","qualified","contactable","engaged","converted","disqualified","suppressed"])})).mutation(async ({ctx,input})=>{
  const [r]=await rows<{id:string;previous:string}>(ctx.db,sql`update crm_leads set lifecycle_status=${input.status},updated_at=now() where id=${input.leadId} returning id,lifecycle_status as previous`);
  if(!r) throw new TRPCError({code:"NOT_FOUND",message:"Lead not found"});
  await ctx.db.execute(sql`insert into crm_activities(lead_id,actor_type,actor_id,activity_type,summary,metadata)
   values(${input.leadId},'human',${ctx.user.id},'status_changed',${`Lead status set to ${input.status}`},${JSON.stringify({status:input.status})}::jsonb)`);
  return {updated:true};
 }),
 recordConsent: adminProcedure.input(z.object({leadId:z.string().uuid(),identityId:z.string().uuid(),channel,purpose:z.enum(["marketing","transactional","service_updates","research"]),
  eventStatus:z.enum(["granted","revoked"]),evidenceType,evidenceReference:z.string().trim().min(3).max(500),notes:z.string().trim().max(1000).optional()})).mutation(async ({ctx,input})=>{
  if(input.eventStatus==="granted" && !["web_form","double_opt_in","inbound_keyword","signed_form","recorded_call","api_callback"].includes(input.evidenceType))
   throw new TRPCError({code:"BAD_REQUEST",message:"A consent grant requires affirmative opt-in evidence"});
  return ctx.db.transaction(async tx=>{
   const [identity]=await rows<{id:string}>(tx,sql`select id from channel_identities where id=${input.identityId} and lead_id=${input.leadId} and channel=${input.channel} limit 1`);
   if(!identity) throw new TRPCError({code:"NOT_FOUND",message:"Channel identity not found for this lead"});
   const [event]=await rows<{id:string}>(tx,sql`insert into consent_records(lead_id,identity_id,channel,purpose,event_status,legal_basis,evidence_type,evidence_reference,recorded_by,notes)
    values(${input.leadId},${input.identityId},${input.channel},${input.purpose},${input.eventStatus},'consent',${input.evidenceType},${input.evidenceReference},${ctx.user.id},${input.notes??null}) returning id`);
   await tx.execute(sql`insert into crm_activities(lead_id,actor_type,actor_id,activity_type,channel,summary,metadata)
    values(${input.leadId},'human',${ctx.user.id},${input.eventStatus==="granted"?"consent_granted":"consent_revoked"},${input.channel},
     ${`Consent ${input.eventStatus} for ${input.purpose}`},${JSON.stringify({consentRecordId:event.id,purpose:input.purpose,evidenceType:input.evidenceType})}::jsonb)`);
   return {id:event.id,recorded:true};
  });
 }),
 marketingEligibility: adminProcedure.input(z.object({identityId:z.string().uuid(),channel})).query(async ({ctx,input})=>{
  const [latest]=await rows<{eventStatus:"granted"|"revoked";purpose:"marketing"|"transactional"|"service_updates"|"research";channel:z.infer<typeof channel>;legalBasis:"consent"|"contract"|"legal_obligation"|"legitimate_interests"|"other";evidenceType:string;evidenceReference:string|null;capturedAt:Date}>(ctx.db,sql`
   select event_status as "eventStatus",purpose,channel,legal_basis as "legalBasis",evidence_type as "evidenceType",evidence_reference as "evidenceReference",captured_at as "capturedAt"
   from consent_records where identity_id=${input.identityId} and channel=${input.channel} and purpose='marketing'
   order by captured_at desc,id desc limit 1`);
  return {eligible:isMarketingConsentEligible(latest),latestEvent:latest?{status:latest.eventStatus,capturedAt:latest.capturedAt,evidenceType:latest.evidenceType}:null};
 }),
 recordScore: adminProcedure.input(z.object({leadId:z.string().uuid(),score:z.number().min(0).max(100),confidence:z.enum(["low","medium","high"]).default("medium"),factors:z.record(z.string(),z.unknown()).default({}),scoringVersion:z.string().trim().min(1).max(80)})).mutation(async ({ctx,input})=>{
  const [r]=await rows<{id:string}>(ctx.db,sql`insert into lead_scores(lead_id,score,confidence,factors,scoring_version,scored_by)
   select id,${input.score},${input.confidence},${JSON.stringify(input.factors)}::jsonb,${input.scoringVersion},${ctx.user.id} from crm_leads where id=${input.leadId} returning id`);
  if(!r) throw new TRPCError({code:"NOT_FOUND",message:"Lead not found"});
  await ctx.db.execute(sql`insert into crm_activities(lead_id,actor_type,actor_id,activity_type,summary,metadata)
   values(${input.leadId},'human',${ctx.user.id},'score_recorded','Lead score recorded',${JSON.stringify({score:input.score,confidence:input.confidence,scoringVersion:input.scoringVersion})}::jsonb)`);
  return {id:r.id};
 }),
 addActivity: adminProcedure.input(z.object({leadId:z.string().uuid(),activityType:z.enum(["note_added","handoff"]),channel:z.enum(["whatsapp","phone","email","facebook","instagram","tiktok","website","internal"]).default("internal"),summary:z.string().trim().min(2).max(1000),metadata:z.record(z.string(),z.unknown()).default({})})).mutation(async ({ctx,input})=>{
  const [r]=await rows<{id:string}>(ctx.db,sql`insert into crm_activities(lead_id,actor_type,actor_id,activity_type,channel,summary,metadata)
   select id,'human',${ctx.user.id},${input.activityType},${input.channel},${input.summary},${JSON.stringify(input.metadata)}::jsonb from crm_leads where id=${input.leadId} returning id`);
  if(!r) throw new TRPCError({code:"NOT_FOUND",message:"Lead not found"});
  return {id:r.id};
 }),
 createOpportunity: adminProcedure.input(z.object({leadId:z.string().uuid(),title:z.string().trim().min(2).max(200),estimatedValue:z.number().nonnegative().optional(),currency:z.enum(["ZMW","USD"]).default("ZMW"),nextActionAt:z.string().datetime().optional()})).mutation(async ({ctx,input})=>{
  const [r]=await rows<{id:string}>(ctx.db,sql`insert into sales_opportunities(lead_id,title,estimated_value,currency,owner_id,next_action_at)
   select id,${input.title},${input.estimatedValue??null},${input.currency},${ctx.user.id},${input.nextActionAt?new Date(input.nextActionAt):null}
   from crm_leads where id=${input.leadId} returning id`);
  if(!r) throw new TRPCError({code:"NOT_FOUND",message:"Lead not found"});
  return {id:r.id};
 }),
});
