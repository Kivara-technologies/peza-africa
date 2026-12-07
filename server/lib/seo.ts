import { formatK } from "../../src/lib/money.js";
import { SHIPPING_FEE_K, isPaymentMethodEnabled } from "../../shared/payments.js";
import { SEO_CATEGORIES } from "../../shared/seoCategories.js";

export const SITE = "https://shop.peza.africa";
export const CATEGORIES: Record<string, string> = SEO_CATEGORIES;
// Add a city only when its page has its own content (see section 1).
export const CITIES: Record<string, string> = {};
export const PUBLIC_PAGES: Record<string, string> = {
  shop: "Shop All Products", "market-prices": "Market Prices in Zambia Today", jobs: "Jobs in Zambia",
  suppliers: "Suppliers", shipping: "Delivery Costs in Zambia", about: "About Us", stories: "PEZA Stories: Zambian Business Tips & Buying Guides",
};
const PRIVATE_PAGES = new Set(["cart", "orders", "wallet", "chat", "profile", "vendor", "settings", "language", "notifications", "login", "track", "rider", "admin", "chilimba"]);
const PRIVATE_STORY_PAGES = new Set(["stories/mine", "stories/write"]);
// Set this once your return policy is published, e.g. 7.
const RETURN_DAYS: number | null = null;

export interface SeoProduct { id: number; name: string; slug: string | null; price: string | number; image: string; stock: number; categorySlug: string | null; vendor: string }
export interface Page { status: number; title: string; description: string; path: string; ogTitle?: string; ogDescription?: string; image?: string; noindex?: boolean; jsonLd?: object[]; ogType?: "website" | "article" }

/** Changes by itself when Airtel Money and MTN MoMo are switched on in shared/payments.ts. */
export function payText(): string {
  const mobile = [isPaymentMethodEnabled("AIRTEL") && "Airtel Money", isPaymentMethodEnabled("MTN") && "MTN MoMo"].filter(Boolean);
  return mobile.length ? `Pay with ${mobile.join(" or ")}` : "Pay cash on delivery";
}
/** The first option that fits; the last one is cut if none do. */
function fit(max: number, ...options: string[]): string {
  const last = options[options.length - 1];
  return options.find((o) => o.length <= max) ?? `${last.slice(0, max - 1).trimEnd()}…`;
}
const title = (...o: string[]) => fit(59, ...o);
const description = (...o: string[]) => fit(154, ...o);

export const isDemo = (p: Pick<SeoProduct, "slug">) => !!p.slug?.startsWith("demo-");

/** 1200 x 630 JPEG for link previews. */
export function ogImage(url: string): string {
  const u = new URL(url, SITE);
  if (u.hostname === "images.unsplash.com") u.search = "?w=1200&h=630&fit=crop&fm=jpg&q=70";
  return u.href;
}

const breadcrumbs = (...items: [string, string][]) => ({
  "@context": "https://schema.org", "@type": "BreadcrumbList",
  itemListElement: items.map(([name, path], i) => ({ "@type": "ListItem", position: i + 1, name, item: SITE + path })),
});

export function productPage(p: SeoProduct): Page {
  const price = formatK(p.price), path = `/product/${p.id}`, inStock = p.stock > 0, stock = inStock ? "In stock" : "Out of stock";
  const category = p.categorySlug ? CATEGORIES[p.categorySlug] : undefined;
  return {
    status: 200, path, noindex: isDemo(p), image: ogImage(p.image),
    title: title(`${p.name} Price in Zambia: ${price} | Peza`, `${p.name} Price in Zambia: ${price}`, `${p.name}: ${price} | Peza`, `${price} ${p.name}`),
    description: description(`Buy ${p.name} in Zambia for ${price}. ${stock}. ${payText()}. Order online or on WhatsApp, no app needed.`, `${p.name}, ${price}. ${stock}. ${payText()}.`),
    ogTitle: title(`${p.name} – ${price}`, `${price} – ${p.name}`),
    ogDescription: `${stock}. ${payText()}. Tap to order.`,
    jsonLd: [
      {
        "@context": "https://schema.org", "@type": "Product", name: p.name, image: [ogImage(p.image)], sku: String(p.id),
        offers: {
          "@type": "Offer", url: SITE + path, price: Number(p.price).toFixed(2), priceCurrency: "ZMW",
          availability: `https://schema.org/${inStock ? "InStock" : "OutOfStock"}`,
          seller: { "@type": "Organization", name: p.vendor },
          shippingDetails: {
            "@type": "OfferShippingDetails",
            shippingRate: { "@type": "MonetaryAmount", value: SHIPPING_FEE_K, currency: "ZMW" },
            shippingDestination: { "@type": "DefinedRegion", addressCountry: "ZM" },
          },
          ...(RETURN_DAYS && { hasMerchantReturnPolicy: {
            "@type": "MerchantReturnPolicy", applicableCountry: "ZM",
            returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow", merchantReturnDays: RETURN_DAYS,
          } }),
        },
      },
      breadcrumbs(["Home", "/"], ...(category ? [[category, `/${p.categorySlug}`] as [string, string]] : []), [p.name, path]),
    ],
  };
}

/** Every page except the homepage and products. */
export function staticPage(path: string): Page {
  const slug = path.split("/")[0];
  const base = { status: 200, path: `/${path}` };
  if (path === slug && CATEGORIES[slug]) {
    const name = CATEGORIES[slug];
    return { ...base, title: title(`${name} Prices in Zambia | Shop Online | Peza`), jsonLd: [breadcrumbs(["Home", "/"], [name, `/${slug}`])],
      description: description(`Compare ${name.toLowerCase()} prices in Kwacha from local sellers in Zambia. ${payText()}. Order online or on WhatsApp.`) };
  }
  if (path === slug && CITIES[slug]) {
    const city = CITIES[slug];
    return { ...base, title: title(`Online Shopping in ${city}, Zambia | Peza`), jsonLd: [breadcrumbs(["Home", "/"], [city, `/${slug}`])],
      description: description(`Shop phones, fashion, groceries and more in ${city}. ${payText()}. Order online or on WhatsApp, no app needed.`) };
  }
  if (PUBLIC_PAGES[path]) return { ...base, title: title(`${PUBLIC_PAGES[path]} | Peza`), description: description(`${PUBLIC_PAGES[path]}. Peza is Zambia's online marketplace, with prices in Kwacha from local sellers.`) };
  if (PRIVATE_STORY_PAGES.has(path) || path.startsWith("stories/write/")) return { ...base, title: "PEZA Stories", description: "Write for PEZA Stories.", noindex: true };
  if (PRIVATE_PAGES.has(slug)) return { ...base, title: "Peza Shop", description: "Peza, Zambia's online marketplace.", noindex: true };
  return { ...base, status: 404, title: "Page not found | Peza", description: "This page does not exist.", noindex: true };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export interface SeoStory { slug: string; title: string; excerpt: string | null; coverImage: string | null; body: string; author: string; publishedAt: Date | null; updatedAt: Date }

export function storyPage(s: SeoStory, summary: string): Page {
  const path = `/stories/${s.slug}`;
  return {
    status: 200, path, image: s.coverImage ? ogImage(s.coverImage) : undefined, ogType: "article",
    title: title(`${s.title} | PEZA Stories`, s.title),
    description: description(s.excerpt || summary),
    ogTitle: title(s.title),
    jsonLd: [
      {
        "@context": "https://schema.org", "@type": "Article", headline: s.title.slice(0, 110), description: s.excerpt || summary,
        ...(s.coverImage && { image: [ogImage(s.coverImage)] }),
        author: { "@type": "Organization", name: s.author }, publisher: { "@type": "Organization", name: "Peza", logo: { "@type": "ImageObject", url: `${SITE}/peza-icon.png` } },
        ...(s.publishedAt && { datePublished: new Date(s.publishedAt).toISOString() }), dateModified: new Date(s.updatedAt).toISOString(),
        mainEntityOfPage: SITE + path,
      },
      breadcrumbs(["Home", "/"], ["PEZA Stories", "/stories"], [s.title, path]),
    ],
  };
}

export function renderHead(p: Page): string {
  const url = SITE + p.path, image = p.image ?? `${SITE}/og-home.jpg`;
  const meta = (key: "name" | "property", name: string, content: string) => `<meta ${key}="${name}" content="${esc(content)}" />`;
  return [
    `<title>${esc(p.title)}</title>`,
    meta("name", "description", p.description),
    p.noindex ? meta("name", "robots", "noindex") : `<link rel="canonical" href="${esc(url)}" />`,
    meta("property", "og:type", p.ogType ?? "website"), meta("property", "og:site_name", "Peza"), meta("property", "og:locale", "en_GB"),
    meta("property", "og:url", url), meta("property", "og:title", p.ogTitle ?? p.title), meta("property", "og:description", p.ogDescription ?? p.description),
    meta("property", "og:image", image), meta("property", "og:image:width", "1200"), meta("property", "og:image:height", "630"),
    meta("name", "twitter:card", "summary_large_image"),
    ...(p.jsonLd ?? []).map((d) => `<script type="application/ld+json">${JSON.stringify(d).replace(/</g, "\\u003c")}</script>`),
  ].join("\n");
}

/** Swap the homepage tags in the built index.html for this page's own. */
export function injectHead(html: string, head: string): string {
  return html
    .replace(/<title>[\s\S]*?<\/title>|<meta (?:name="(?:description|keywords|robots|twitter:[^"]*)"|property="og:[^"]*")[^>]*>|<link rel="canonical"[^>]*>|<script type="application\/ld\+json">[\s\S]*?<\/script>/g, "")
    .replace("</head>", () => `${head}\n</head>`);
}

// ------------------------------------------------------------ server-rendered body
// Crawlers that don't run JavaScript (Bing, AI assistants, link previews) and Google's
// first pass get real content and <a href> links. React replaces it on mount.

export interface BodyLink { href: string; text: string; note?: string }
export interface BodyContent { h1: string; intro?: string; facts?: string[]; description?: string | null; image?: { src: string; alt: string }; breadcrumbs?: BodyLink[]; sections?: { heading: string; links: BodyLink[] }[] }

const navLinks = (): BodyLink[] => [{ href: "/", text: "Home" }, ...Object.entries(CATEGORIES).map(([slug, name]) => ({ href: `/${slug}`, text: name })), { href: "/stories", text: "PEZA Stories" }, { href: "/shipping", text: "Delivery costs" }, { href: "/about", text: "About Peza" }];

export function renderBody(c: BodyContent): string {
  const a = (l: BodyLink) => `<a href="${esc(l.href)}">${esc(l.text)}</a>${l.note ? ` <span>${esc(l.note)}</span>` : ""}`;
  const list = (links: BodyLink[]) => `<ul>${links.map((l) => `<li>${a(l)}</li>`).join("")}</ul>`;
  return [
    `<div data-ssr="1" style="max-width:960px;margin:0 auto;padding:16px;font-family:system-ui,sans-serif;color:#3E2723;line-height:1.5">`,
    c.breadcrumbs?.length ? `<nav aria-label="Breadcrumb">${c.breadcrumbs.map(a).join(" › ")}</nav>` : "",
    `<h1>${esc(c.h1)}</h1>`,
    c.image ? `<img src="${esc(c.image.src)}" alt="${esc(c.image.alt)}" width="600" height="600" style="max-width:100%;height:auto" loading="eager" />` : "",
    c.facts?.length ? `<ul>${c.facts.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>` : "",
    c.intro ? `<p>${esc(c.intro)}</p>` : "",
    c.description ? `<p>${esc(c.description)}</p>` : "",
    ...(c.sections ?? []).filter((s) => s.links.length).map((s) => `<section><h2>${esc(s.heading)}</h2>${list(s.links)}</section>`),
    `<nav aria-label="Shop">${list(navLinks())}</nav>`,
    `</div>`,
  ].join("");
}

/** Puts the server-rendered content inside the empty React root. */
export function injectBody(html: string, body: string): string {
  return html.replace(/<div id="root">\s*<\/div>/, () => `<div id="root">${body}</div>`);
}

export interface SeoOverride { title: string | null; meta_description: string | null; h1: string | null; image_alt: string | null }

/** Approved SEO wording replaces the generated title/description (facts stay in structured data). */
export function applyOverride(page: Page, o: SeoOverride | null | undefined): Page {
  if (!o) return page;
  return { ...page, title: o.title?.trim() || page.title, description: o.meta_description?.trim() || page.description };
}

export const productLink = (p: { id: number; name: string; price: string | number }): BodyLink => ({ href: `/product/${p.id}`, text: p.name, note: formatK(p.price) });

export function productBody(p: SeoProduct & { description: string | null }, related: { id: number; name: string; price: string | number }[], o?: SeoOverride | null): BodyContent {
  const category = p.categorySlug ? CATEGORIES[p.categorySlug] : undefined;
  return {
    h1: o?.h1?.trim() || p.name,
    breadcrumbs: [{ href: "/", text: "Home" }, ...(category ? [{ href: `/${p.categorySlug}`, text: category }] : [])],
    image: { src: p.image, alt: o?.image_alt?.trim() || p.name },
    facts: [`Price: ${formatK(p.price)}`, p.stock > 0 ? "In stock" : "Out of stock", `Sold by ${p.vendor}`, payText(), `Delivery in Zambia: ${formatK(SHIPPING_FEE_K)}`],
    description: p.description,
    sections: [{ heading: category ? `More ${category.toLowerCase()} in Zambia` : "More products", links: related.map(productLink) }],
  };
}

export function listingBody(path: string, products: { id: number; name: string; price: string | number }[]): BodyContent {
  if (path === "") return { h1: "Online shopping in Zambia", intro: `Shop phones, fashion, groceries and more from Zambian sellers. Prices in Kwacha. ${payText()}. Order online or on WhatsApp, no app needed.`, sections: [{ heading: "Products", links: products.map(productLink) }] };
  const name = CATEGORIES[path];
  return { h1: `${name} prices in Zambia`, breadcrumbs: [{ href: "/", text: "Home" }], intro: `Compare ${name.toLowerCase()} prices in Kwacha from local sellers. ${payText()}. Order online or on WhatsApp.`, sections: [{ heading: `${name} for sale`, links: products.map(productLink) }] };
}

export function simpleBody(page: Page, intro?: string): BodyContent {
  return { h1: page.title.replace(/ \| (Peza|PEZA Stories)$/, ""), intro: intro ?? page.description };
}

/** /llms.txt: a plain summary for AI assistants, from the same facts as the site. */
export function llmsTxt(categories: { slug: string; name: string }[]): string {
  return [
    "# Peza",
    "",
    `> Peza (shop.peza.africa) is an online marketplace in Zambia. Local sellers list products with prices in Zambian Kwacha (K). ${payText()}. Delivery within Zambia costs ${formatK(SHIPPING_FEE_K)}. Shoppers can order on the website or on WhatsApp, without an app.`,
    "",
    "## Shop",
    ...categories.map((c) => `- [${c.name}](${SITE}${CATEGORIES[c.slug] ? `/${c.slug}` : `/shop?cat=${c.slug}`})`),
    "",
    "## Information",
    `- [Delivery costs in Zambia](${SITE}/shipping)`,
    `- [Market prices in Zambia](${SITE}/market-prices)`,
    `- [PEZA Stories: business tips and buying guides](${SITE}/stories)`,
    `- [About Peza](${SITE}/about)`,
    "",
    "## Notes",
    "- Prices and stock change; the product page is the source of truth.",
    `- Sitemap: ${SITE}/sitemap.xml`,
    "",
  ].join("\n");
}
