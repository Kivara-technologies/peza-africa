// Share links that show up by name on the admin Visitors page.

export const SHARE_PLACES = {
  whatsapp: { label: "WhatsApp status or group", source: "whatsapp", medium: "social" },
  facebook: { label: "Facebook", source: "facebook", medium: "social" },
  instagram: { label: "Instagram", source: "instagram", medium: "social" },
  tiktok: { label: "TikTok", source: "tiktok", medium: "social" },
  flyer: { label: "Flyer or poster", source: "flyer", medium: "print" },
} as const;
export type SharePlace = keyof typeof SHARE_PLACES;

export const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

export function campaignLink(path: string, place: SharePlace, name: string, origin = "https://shop.peza.africa"): string {
  const url = new URL(path.startsWith("/") ? path : `/${path}`, origin);
  const { source, medium } = SHARE_PLACES[place];
  url.searchParams.set("utm_source", source);
  url.searchParams.set("utm_medium", medium);
  url.searchParams.set("utm_campaign", slugify(name) || "share");
  return url.toString();
}
