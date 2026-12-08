// Pure helpers: normalise contact identities and build stable dedupe keys.
import { createHash } from "node:crypto";
import { normalizeZambianPhone } from "../lib/phone.js";
import type { Channel } from "./types.js";

export class IdentityError extends Error {}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Canonical form of a contact value, or throws IdentityError if it is not valid for the channel. */
export function normalizeIdentity(ch: Channel, raw: string): string {
  const v = raw.trim();
  if (!v) throw new IdentityError("Enter a contact value");
  switch (ch) {
    case "email": {
      const e = v.toLowerCase();
      if (!EMAIL.test(e) || e.length > 254) throw new IdentityError("Enter a valid email address");
      return e;
    }
    case "phone":
    case "whatsapp": {
      const p = normalizeZambianPhone(v);
      if (!p) throw new IdentityError("Enter a valid phone number");
      return p;
    }
    case "website": {
      try {
        const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
        return u.hostname.toLowerCase().replace(/^www\./, "");
      } catch {
        throw new IdentityError("Enter a valid website");
      }
    }
    default: {
      // Social handles: accept @handle or a profile URL; keep the handle only.
      const handle = v.replace(/^https?:\/\/(www\.)?[^/]+\//i, "").replace(/^@/, "").split(/[/?#]/)[0].toLowerCase();
      if (!/^[a-z0-9._-]{1,100}$/.test(handle)) throw new IdentityError("Enter a valid social handle");
      return handle;
    }
  }
}

/** sha256 of channel + value. Used for the suppression list so it holds no readable contact details. */
export function identityHash(ch: Channel | "all", normalized: string): string {
  return createHash("sha256").update(`${ch}:${normalized}`).digest("hex");
}

const clean = (s: string | null | undefined) =>
  (s ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").replace(/\b(ltd|limited|enterprises?|co|company|trading|zambia)\b/g, "").replace(/\s+/g, " ").trim();

/**
 * One business = one key. Prefers the strongest identity (phone/WhatsApp, then email, then website);
 * otherwise falls back to name + district/town so repeated research of the same shop collides.
 */
export function dedupeKey(input: {
  businessName?: string | null; contactName?: string | null; country?: string | null; district?: string | null; town?: string | null;
  identities: { channel: Channel; normalized: string }[];
}): string {
  const rank: Channel[] = ["whatsapp", "phone", "email", "website"];
  for (const ch of rank) {
    const hit = input.identities.find((i) => i.channel === ch);
    // Phone and WhatsApp are the same person in Zambia; share one namespace.
    if (hit) return createHash("sha256").update(`${ch === "whatsapp" ? "phone" : ch}:${hit.normalized}`).digest("hex");
  }
  const nk = nameKey(input);
  if (nk) return nk;
  const name = clean(input.businessName) || clean(input.contactName);
  if (!name) throw new IdentityError("A lead needs a business name, contact name or contact identity");
  return createHash("sha256").update(`name:${name}|${clean(input.country) || "zambia"}|`).digest("hex");
}

/**
 * Fingerprint of business name + district/town, stored on every lead so a later name-only discovery
 * matches a lead first found by phone. Null without a place, to avoid merging same-named shops nationwide.
 */
export function nameKey(input: { businessName?: string | null; contactName?: string | null; country?: string | null; district?: string | null; town?: string | null }): string | null {
  const name = clean(input.businessName) || clean(input.contactName);
  const place = clean(input.district) || clean(input.town);
  if (!name || !place) return null;
  return createHash("sha256").update(`name:${name}|${clean(input.country) || "zambia"}|${place}`).digest("hex");
}
