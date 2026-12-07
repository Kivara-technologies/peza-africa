import { eq, gt } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { CATEGORIES, CITIES, PUBLIC_PAGES, SITE, isDemo } from "../server/lib/seo.js";

export const config = { runtime: "nodejs" };

export async function GET(): Promise<Response> {
  const products = await db.select({ id: schema.products.id, slug: schema.products.slug }).from(schema.products).where(gt(schema.products.stock, 0)).limit(45000);
  const stories = await db.select({ slug: schema.stories.slug }).from(schema.stories).where(eq(schema.stories.status, "published")).limit(5000);
  const paths = ["", ...Object.keys({ ...CATEGORIES, ...CITIES, ...PUBLIC_PAGES }), ...products.filter((p) => !isDemo(p)).map((p) => `product/${p.id}`), ...stories.map((s) => `stories/${s.slug}`)];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths.map((p) => `<url><loc>${SITE}/${p}</loc></url>`).join("\n")}\n</urlset>`;
  return new Response(xml, { headers: { "content-type": "application/xml", "cache-control": "public, s-maxage=3600" } });
}
