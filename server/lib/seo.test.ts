import { describe, it, expect } from "vitest";
import { injectHead, productPage, renderHead, staticPage } from "./seo.js";

const product = { id: 7, name: 'Men\'s "Ankara" Shirt', slug: null, price: "180", image: "https://images.unsplash.com/photo-1?w=600", stock: 3, categorySlug: "fashion", vendor: "Shop </script>" };

describe("page tags", () => {
  it("keeps titles under 60 and descriptions under 155 characters", () => {
    const page = productPage({ ...product, name: "A very long product name that a seller typed in without thinking about search" });
    expect(page.title.length).toBeLessThan(60);
    expect(page.description.length).toBeLessThan(155);
  });
  it("puts the price in the link preview and escapes seller text", () => {
    const head = renderHead(productPage(product));
    expect(head).toContain('og:title" content="Men\'s &quot;Ankara&quot; Shirt – K180"');
    expect(head).toContain('canonical" href="https://shop.peza.africa/product/7"');
    expect(head).not.toContain("Shop </script>");
  });
  it("keeps demo products and private pages out of search", () => {
    expect(renderHead(productPage({ ...product, slug: "demo-x" }))).toContain("noindex");
    expect(renderHead(staticPage("cart"))).toContain("noindex");
  });
  it("returns 404 for unknown pages", () => expect(staticPage("nope").status).toBe(404));
  it("replaces the homepage tags", () => {
    const html = injectHead('<head><title>Home</title><link rel="canonical" href="/" /><meta property="og:title" content="Home" /></head>', "<title>$& New</title>");
    expect(html).toBe("<head><title>$& New</title>\n</head>");
  });
});
