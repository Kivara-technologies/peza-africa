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
