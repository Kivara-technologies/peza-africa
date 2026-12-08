import { describe, it, expect } from "vitest";
import { dedupeKey, identityHash, normalizeIdentity, IdentityError } from "./identity.js";
import { scoreLead, QUALIFY_AT } from "./scoring.js";
import { decide, isStopMessage, withinContactHours, type ConsentRow } from "./policy.js";
import { backoffSeconds } from "./queue.js";

const granted: ConsentRow = { id: "c1", eventStatus: "granted", purpose: "marketing", legalBasis: "consent", evidenceType: "inbound_keyword", evidenceReference: "wamid.123" };
const noon = new Date("2026-12-08T10:00:00Z"); // 12:00 Lusaka
const base = { purpose: "marketing" as const, suppressed: false, identityStatus: "unverified", leadStatus: "contactable", latestConsent: granted, now: noon, lastSentAt: null, sentLast30Days: 0 };

describe("identity", () => {
  it("normalises Zambian numbers to E.164 and shares phone/WhatsApp dedupe", () => {
    expect(normalizeIdentity("whatsapp", "0977 123 456")).toBe("+260977123456");
    expect(normalizeIdentity("phone", "+260 97 7123456")).toBe("+260977123456");
    const a = dedupeKey({ identities: [{ channel: "whatsapp", normalized: "+260977123456" }] });
    const b = dedupeKey({ businessName: "Other name", identities: [{ channel: "phone", normalized: "+260977123456" }] });
    expect(a).toBe(b);
  });
  it("rejects bad values", () => {
    expect(() => normalizeIdentity("email", "nope")).toThrow(IdentityError);
    expect(() => normalizeIdentity("phone", "12")).toThrow(IdentityError);
  });
  it("collapses name variants in the same district", () => {
    const k1 = dedupeKey({ businessName: "Mwila Hardware Ltd", district: "Kitwe", identities: [] });
    const k2 = dedupeKey({ businessName: "mwila  hardware", district: "kitwe", identities: [] });
    expect(k1).toBe(k2);
    expect(dedupeKey({ businessName: "Mwila Hardware", district: "Ndola", identities: [] })).not.toBe(k1);
  });
  it("normalises websites and social handles, hashes without exposing values", () => {
    expect(normalizeIdentity("website", "https://www.Shop.co.zm/about")).toBe("shop.co.zm");
    expect(normalizeIdentity("instagram", "https://instagram.com/Peza_Shop/")).toBe("peza_shop");
    expect(identityHash("phone", "+260977123456")).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("scoring", () => {
  it("caps at 100 and never uses contact permission", () => {
    const r = scoreLead({ verifiedActiveBusiness: true, relevantCategory: true, clearOffering: true, hasWebsiteOrCatalog: true, intentSignal: "strong", weakOnlinePresence: true, locationKnown: true, sourceApproved: true });
    expect(r.score).toBe(100);
    expect(r.confidence).toBe("high");
    expect(Object.keys(r.breakdown)).not.toContain("consent");
  });
  it("penalises leads already on Peza and keeps empty leads unqualified", () => {
    expect(scoreLead({}).score).toBe(0);
    expect(scoreLead({ relevantCategory: true, verifiedActiveBusiness: true, clearOffering: true, alreadyOnPeza: true }).score).toBeLessThan(QUALIFY_AT);
  });
});

describe("contact policy", () => {
  it("allows evidenced, fresh marketing consent in business hours", () => {
    expect(decide(base)).toEqual({ ok: true, consentId: "c1" });
  });
  it("blocks in the right order", () => {
    expect(decide({ ...base, suppressed: true })).toEqual({ ok: false, reason: "suppressed" });
    expect(decide({ ...base, latestConsent: null })).toEqual({ ok: false, reason: "no_consent" });
    expect(decide({ ...base, latestConsent: { ...granted, eventStatus: "revoked" } })).toEqual({ ok: false, reason: "consent_revoked" });
    expect(decide({ ...base, latestConsent: { ...granted, evidenceType: "admin_record" } })).toEqual({ ok: false, reason: "consent_without_evidence" });
    expect(decide({ ...base, latestConsent: { ...granted, evidenceReference: " " } })).toEqual({ ok: false, reason: "consent_without_evidence" });
    expect(decide({ ...base, leadStatus: "erased" })).toEqual({ ok: false, reason: "lead_not_contactable" });
    expect(decide({ ...base, campaign: { status: "pending_approval", sentToday: 0, dailyCap: 10 } })).toEqual({ ok: false, reason: "campaign_not_approved" });
    expect(decide({ ...base, campaign: { status: "approved", sentToday: 10, dailyCap: 10 } })).toEqual({ ok: false, reason: "campaign_cap_reached" });
  });
  it("respects Lusaka quiet hours and frequency caps", () => {
    expect(decide({ ...base, now: new Date("2026-12-08T19:00:00Z") })).toEqual({ ok: false, reason: "quiet_hours" }); // 21:00 Lusaka
    expect(withinContactHours(new Date("2026-12-08T06:00:00Z"))).toBe(true); // 08:00
    expect(withinContactHours(new Date("2026-12-08T05:59:00Z"))).toBe(false);
    expect(decide({ ...base, lastSentAt: new Date(noon.getTime() - 2 * 86_400_000) })).toEqual({ ok: false, reason: "frequency_cap" });
    expect(decide({ ...base, sentLast30Days: 3 })).toEqual({ ok: false, reason: "frequency_cap" });
  });
  it("public numbers are not consent: a high-scoring lead with no opt-in is blocked", () => {
    expect(decide({ ...base, leadStatus: "qualified", latestConsent: null }).ok).toBe(false);
  });
  it("recognises STOP in English and common Zambian phrasing", () => {
    for (const s of ["STOP", "stop.", " Unsubscribe ", "opt out", "Leka", "remove me"]) expect(isStopMessage(s)).toBe(true);
    for (const s of ["don't stop", "stop by tomorrow?", "", null]) expect(isStopMessage(s)).toBe(false);
  });
});

describe("queue backoff", () => {
  it("grows and caps", () => {
    expect([1, 2, 3, 4, 5, 9].map(backoffSeconds)).toEqual([30, 120, 600, 1800, 7200, 7200]);
  });
});
