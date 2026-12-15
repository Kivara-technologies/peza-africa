import { describe, expect, it } from "vitest";
import { seoReadiness } from "./seoScore";

const base = {
  technical: 99, pagesChecked: 80, sitemapUrls: 775,
  products: { eligible: 757, noPhoto: 757, thin: 29, optimised: 0 },
  measurement: { searchConsole: false, pagespeed: false, ga4: false },
};

describe("seoReadiness", () => {
  it("does not let a clean technical audit hide an empty catalogue", () => {
    const r = seoReadiness(base);
    expect(r.score).toBeLessThan(60);
    expect(r.complete).toBe(false);
    expect(r.gaps).toContain("Connect Search Console");
    expect(r.gaps.some((g) => g.startsWith("Add real photos"))).toBe(true);
  });

  it("reaches 100 only when every part is done", () => {
    const r = seoReadiness({ ...base, technical: 100, pagesChecked: 775, products: { eligible: 10, noPhoto: 0, thin: 0, optimised: 10 }, measurement: { searchConsole: true, pagespeed: true, ga4: true } });
    expect(r.score).toBe(100);
    expect(r.complete).toBe(true);
    expect(r.gaps).toEqual([]);
  });

  it("re-weights when a part has no data", () => {
    const r = seoReadiness({ ...base, technical: null, products: { eligible: 0, noPhoto: 0, thin: 0, optimised: 0 }, measurement: { searchConsole: true, pagespeed: false, ga4: false } });
    expect(r.score).toBe(60);
    expect(r.complete).toBe(false);
  });

  it("flags low audit coverage", () => {
    expect(seoReadiness(base).coverage).toBeCloseTo(80 / 775);
    expect(seoReadiness(base).gaps).toContain("Audit covers 10% of the sitemap");
  });
});
