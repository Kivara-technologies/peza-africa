import { sql, type SQL } from "drizzle-orm";

export type ConsentEvent = {
 eventStatus: "granted" | "revoked";
 purpose: "marketing" | "transactional" | "service_updates" | "research";
 channel: "whatsapp" | "phone" | "email" | "facebook" | "instagram" | "tiktok" | "website";
 legalBasis: "consent" | "contract" | "legal_obligation" | "legitimate_interests" | "other";
 evidenceType: string;
 evidenceReference: string | null;
};

/** Fail closed: require the latest explicit, evidenced, channel-specific marketing opt-in. */
export function isMarketingConsentEligible(event: ConsentEvent | null | undefined): boolean {
 return !!event && event.eventStatus === "granted" && event.purpose === "marketing"
  && event.legalBasis === "consent" && typeof event.evidenceReference === "string"
  && event.evidenceReference.trim().length > 0
  && ["web_form","double_opt_in","inbound_keyword","signed_form","recorded_call","api_callback"].includes(event.evidenceType);
}


type ConsentDb = { execute: (query: SQL) => Promise<unknown> };
export async function checkMarketingConsent(
 db: ConsentDb,
 identityId: string,
 channel: ConsentEvent["channel"],
): Promise<{ eligible: boolean; latestEvent: { status: "granted" | "revoked"; capturedAt: Date; evidenceType: string } | null }> {
 const [latest] = (await db.execute(sql\`
  select event_status as "eventStatus", purpose, channel, legal_basis as "legalBasis",
   evidence_type as "evidenceType", evidence_reference as "evidenceReference", captured_at as "capturedAt"
  from consent_records
  where identity_id = \${identityId} and channel = \${channel} and purpose = 'marketing'
  order by captured_at desc, id desc limit 1
 \`)) as unknown as (ConsentEvent & { capturedAt: Date })[];
 return {
  eligible: isMarketingConsentEligible(latest),
  latestEvent: latest ? { status: latest.eventStatus, capturedAt: latest.capturedAt, evidenceType: latest.evidenceType } : null,
 };
}
