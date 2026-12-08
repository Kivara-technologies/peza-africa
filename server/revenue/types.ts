// Shared vocabulary for the Revenue Engine (Hunter, Ambassador, Closer, orchestrator).
// Values mirror the CHECK constraints in db/migrations/0025_revenue_engine_foundation.sql.
import { z } from "zod";

export const AGENTS = ["hunter", "ambassador", "closer", "orchestrator"] as const;
export const agentId = z.enum(AGENTS);
export type AgentId = z.infer<typeof agentId>;

export const CHANNELS = ["whatsapp", "phone", "email", "facebook", "instagram", "tiktok", "website"] as const;
export const channel = z.enum(CHANNELS);
export type Channel = z.infer<typeof channel>;

export const purpose = z.enum(["marketing", "transactional", "service_updates", "research"]);
export type Purpose = z.infer<typeof purpose>;

export const leadType = z.enum(["seller", "buyer", "both"]);
export type LeadType = z.infer<typeof leadType>;

// The commercial ladder. Each step is a different level of success; never collapse them.
export const LIFECYCLE = ["researched", "qualified", "contactable", "engaged", "registered", "activated", "transacting", "disqualified", "suppressed", "erased"] as const;
export const lifecycleStatus = z.enum(LIFECYCLE);
export type LifecycleStatus = z.infer<typeof lifecycleStatus>;

export const sourceType = z.enum(["public_directory", "business_website", "social_profile", "referral", "inbound", "manual", "marketplace", "partner", "other"]);
export const collectionBasis = z.enum(["public_business_information", "user_provided", "referral", "consented", "manual_research", "other"]);

// Only these count as evidence of an opt-in.
export const OPT_IN_EVIDENCE = ["web_form", "double_opt_in", "inbound_keyword", "signed_form", "recorded_call", "api_callback"] as const;
export const evidenceType = z.enum([...OPT_IN_EVIDENCE, "user_request", "admin_record", "other"]);
export type EvidenceType = z.infer<typeof evidenceType>;

export const ZAMBIA_PROVINCES = ["Central", "Copperbelt", "Eastern", "Luapula", "Lusaka", "Muchinga", "Northern", "North-Western", "Southern", "Western"] as const;
export const province = z.enum(ZAMBIA_PROVINCES);
