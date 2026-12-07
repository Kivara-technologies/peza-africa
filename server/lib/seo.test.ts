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

describe("server-rendered body", () => {
  it("puts an H1, facts and crawlable links inside the React root", async () => {
    const { injectBody, productBody, renderBody } = await import("./seo.js");
    const html = injectBody('<body><div id="root"></div></body>', renderBody(productBody({ ...product, description: "Cotton <b>shirt</b>" }, [{ id: 8, name: "Kitenge Dress", price: "250" }])));
    expect(html).toContain('<div id="root"><div data-ssr="1"');
    expect(html).toContain("<h1>Men's &quot;Ankara&quot; Shirt</h1>");
    expect(html).toContain('<a href="/product/8">Kitenge Dress</a>');
    expect(html).toContain('<a href="/fashion">Fashion</a>');
    expect(html).toContain("Cotton &lt;b&gt;shirt&lt;/b&gt;");
    expect(html).not.toMatch(/review|rating/i);
  });
  it("uses approved wording without touching facts", async () => {
    const { applyOverride } = await import("./seo.js");
    const page = applyOverride(productPage(product), { title: "Ankara Shirt in Lusaka | Peza", meta_description: null, h1: null, image_alt: null });
    expect(page.title).toBe("Ankara Shirt in Lusaka | Peza");
    expect(page.description).toBe(productPage(product).description);
    expect(JSON.stringify(page.jsonLd)).toContain('"price":"180.00"');
  });
  it("writes llms.txt from site facts", async () => {
    const { llmsTxt } = await import("./seo.js");
    const t = llmsTxt([{ slug: "agro", name: "Agro & Farming" }, { slug: "cars", name: "Cars" }]);
    expect(t).toMatch(/^# Peza\n/);
    expect(t).toContain("(https://shop.peza.africa/agro)");
    expect(t).toContain("(https://shop.peza.africa/shop?cat=cars)");
    expect(t).not.toMatch(/#1|leading|best/i);
  });
});
