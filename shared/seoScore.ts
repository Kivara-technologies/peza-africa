// One honest "SEO readiness" number for the admin overview. The technical audit
// alone can read 99 while every product lacks a photo and nothing measures Google,
// so readiness blends three parts and says when it is based on partial data.
// Pure: used by the server (overview) and unit-tested.

export interface ReadinessInput {
  /** Technical audit score 0-100, or null if no audit has run. */
  technical: number | null;
  pagesChecked: number;
  sitemapUrls: number;
  products: { eligible: number; noPhoto: number; thin: number; optimised: number };
  measurement: { searchConsole: boolean; pagespeed: boolean; ga4: boolean };
}

export interface ReadinessPart { key: "technical" | "catalogue" | "measurement"; label: string; score: number | null; weight: number; note: string }
export interface Readiness { score: number | null; complete: boolean; coverage: number | null; parts: ReadinessPart[]; gaps: string[] }

export const READINESS_WEIGHTS = { technical: 0.4, catalogue: 0.4, measurement: 0.2 } as const;

const share = (part: number, total: number) => (total > 0 ? Math.max(0, Math.min(1, part / total)) : 0);

export function seoReadiness(i: ReadinessInput): Readiness {
  const coverage = i.sitemapUrls > 0 ? share(i.pagesChecked, i.sitemapUrls) : null;
  const p = i.products;
  // Catalogue: photos matter most (Google Images, link previews, Merchant Center, trust).
  const photo = share(p.eligible - p.noPhoto, p.eligible);
  const copy = share(p.eligible - p.thin, p.eligible);
  const optimised = share(p.optimised, p.eligible);
  const catalogue = p.eligible > 0 ? Math.round((photo * 0.5 + copy * 0.25 + optimised * 0.25) * 100) : null;
  const m = i.measurement;
  const measurement = Math.round(((m.searchConsole ? 0.6 : 0) + (m.pagespeed ? 0.2 : 0) + (m.ga4 ? 0.2 : 0)) * 100);

  const parts: ReadinessPart[] = [
    { key: "technical", label: "Technical", score: i.technical, weight: READINESS_WEIGHTS.technical,
      note: i.technical === null ? "No audit yet" : `${i.pagesChecked} of ${i.sitemapUrls || "?"} sitemap pages checked` },
    { key: "catalogue", label: "Catalogue", score: catalogue, weight: READINESS_WEIGHTS.catalogue,
      note: p.eligible ? `${p.eligible - p.noPhoto} of ${p.eligible} with a real photo` : "No eligible products" },
    { key: "measurement", label: "Measurement", score: measurement, weight: READINESS_WEIGHTS.measurement,
      note: m.searchConsole ? (m.pagespeed ? "Search Console and PageSpeed on" : "PageSpeed key missing") : "Search Console not connected" },
  ];

  const gaps: string[] = [];
  if (!m.searchConsole) gaps.push("Connect Search Console");
  if (p.eligible && p.noPhoto / p.eligible > 0.5) gaps.push(`Add real photos (${p.noPhoto} products have none)`);
  if (p.thin) gaps.push(`Lengthen ${p.thin} thin product description${p.thin === 1 ? "" : "s"}`);
  if (p.eligible && optimised < 0.1) gaps.push("Approve product SEO drafts");
  if (!m.pagespeed) gaps.push("Add PAGESPEED_API_KEY");
  if (coverage !== null && coverage < 0.5) gaps.push(`Audit covers ${Math.round(coverage * 100)}% of the sitemap`);

  const scored = parts.filter((x) => x.score !== null);
  if (scored.length === 0) return { score: null, complete: false, coverage, parts, gaps };
  const weight = scored.reduce((s, x) => s + x.weight, 0);
  const score = Math.round(scored.reduce((s, x) => s + (x.score as number) * x.weight, 0) / weight);
  const complete = scored.length === parts.length && m.searchConsole && (coverage ?? 0) >= 0.5;
  return { score, complete, coverage, parts, gaps };
}
