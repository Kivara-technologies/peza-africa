import { describe, expect, it } from "vitest";
import { isMarketingConsentEligible } from "./consent.js";
const valid = { eventStatus: "granted" as const, purpose: "marketing" as const, channel: "whatsapp" as const, legalBasis: "consent" as const, evidenceType: "web_form", evidenceReference: "form-submission-123" };
describe("isMarketingConsentEligible", () => {
 it("allows evidenced explicit opt-in", () => expect(isMarketingConsentEligible(valid)).toBe(true));
 it("fails closed without an event", () => expect(isMarketingConsentEligible(null)).toBe(false));
 it("does not treat public directory data as consent", () => expect(isMarketingConsentEligible({ ...valid, evidenceType: "other" })).toBe(false));
 it("blocks a revoked latest event", () => expect(isMarketingConsentEligible({ ...valid, eventStatus: "revoked" })).toBe(false));
 it("requires marketing purpose", () => expect(isMarketingConsentEligible({ ...valid, purpose: "transactional" })).toBe(false));
 it("requires consent legal basis", () => expect(isMarketingConsentEligible({ ...valid, legalBasis: "legitimate_interests" })).toBe(false));
 it("requires an evidence reference", () => expect(isMarketingConsentEligible({ ...valid, evidenceReference: " " })).toBe(false));
});
