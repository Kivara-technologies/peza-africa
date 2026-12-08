// Pure lead scoring. Measures commercial quality only. Permission to contact is deliberately NOT an input:
// a 95/100 lead with no consent still never enters an outbound queue (see policy.ts).
import { z } from "zod";

export const SCORING_VERSION = "v1.2026-12";

export const scoreFactors = z.object({
  verifiedActiveBusiness: z.boolean().default(false),   // source shows recent trading activity
  relevantCategory: z.boolean().default(false),         // matches a Peza category with demand/supply gaps
  clearOffering: z.boolean().default(false),            // identifiable products/services (seller) or needs (buyer)
  hasWebsiteOrCatalog: z.boolean().default(false),
  intentSignal: z.enum(["none", "weak", "strong"]).default("none"), // selling/buying intent observed
  weakOnlinePresence: z.boolean().default(false),       // a seller Peza can most help
  locationKnown: z.boolean().default(false),            // province + district/town
  sourceApproved: z.boolean().default(false),           // an admin approved the source for use
  alreadyOnPeza: z.boolean().default(false),            // linked profile exists: not a new acquisition
});
export type ScoreFactors = z.infer<typeof scoreFactors>;

export interface ScoreResult { score: number; confidence: "low" | "medium" | "high"; breakdown: Record<string, number>; version: string }

export function scoreLead(input: Partial<ScoreFactors>): ScoreResult {
  const f = scoreFactors.parse(input);
  const b: Record<string, number> = {
    verifiedActiveBusiness: f.verifiedActiveBusiness ? 20 : 0,
    relevantCategory: f.relevantCategory ? 20 : 0,
    clearOffering: f.clearOffering ? 15 : 0,
    hasWebsiteOrCatalog: f.hasWebsiteOrCatalog ? 5 : 0,
    intentSignal: f.intentSignal === "strong" ? 20 : f.intentSignal === "weak" ? 8 : 0,
    weakOnlinePresence: f.weakOnlinePresence ? 10 : 0,
    locationKnown: f.locationKnown ? 10 : 0,
  };
  let score = Object.values(b).reduce((a, n) => a + n, 0);
  if (f.alreadyOnPeza) { b.alreadyOnPeza = -30; score -= 30; }
  score = Math.max(0, Math.min(100, score));
  const evidence = [f.verifiedActiveBusiness, f.sourceApproved, f.locationKnown].filter(Boolean).length;
  const confidence = evidence >= 3 ? "high" : evidence === 2 ? "medium" : "low";
  return { score, confidence, breakdown: b, version: SCORING_VERSION };
}

/** Qualification threshold: research output only moves to 'qualified' at or above this. */
export const QUALIFY_AT = 55;
