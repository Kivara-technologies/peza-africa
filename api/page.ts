import { and, eq } from "drizzle-orm";
import { db, schema } from "../db/index.js";
import { CATEGORIES, injectHead, productPage, renderHead, staticPage, storyPage } from "../server/lib/seo.js";
import { autoExcerpt } from "../shared/stories.js";

export const config = { runtime: "nodejs" };
let shell: string | undefined; // index.html, kept for the life of this deployment

export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = (url.searchParams.get("path") ?? url.pathname).replace(/^\/+|\/+$/g, "");
  if (!shell) {
    const res = await fetch(new URL("/index.html", url), { headers: { cookie: req.headers.get("cookie") ?? "" } }); // cookie: previews are sign-in protected
    if (!res.ok) return new Response("Temporarily unavailable", { status: 503 });
    shell = await res.text();
  }
  // /shop?cat=fashion is the same page as /fashion.
  const cat = url.searchParams.get("cat") ?? "";
  let page = staticPage(path === "shop" && CATEGORIES[cat] ? cat : path);
  const id = Number(path.match(/^product\/(\d{1,9})$/)?.[1]);
  if (id) {
    try {
      const [product] = await db.select().from(schema.products).where(eq(schema.products.id, id)).limit(1);
      if (product) page = productPage(product);
    } catch (e) {
      // The shop still opens, and 503 tells Google to come back rather than drop the page.
      console.error("[page] product lookup failed:", e instanceof Error ? e.name : e);
      return new Response(shell, { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }
  }
  const storySlug = path.match(/^stories\/([a-z0-9-]{1,120})$/)?.[1];
  if (storySlug && storySlug !== "mine" && storySlug !== "write") {
    try {
      const [row] = await db.select({ story: schema.stories, author: schema.profiles.businessName, authorName: schema.profiles.name }).from(schema.stories)
        .innerJoin(schema.profiles, eq(schema.profiles.id, schema.stories.authorId))
        .where(and(eq(schema.stories.slug, storySlug), eq(schema.stories.status, "published"))).limit(1);
      page = row ? storyPage({ ...row.story, author: row.author || row.authorName || "Peza" }, autoExcerpt(row.story.body, 150)) : { ...page, status: 404, title: "Story not found | Peza", description: "This story does not exist.", noindex: true };
    } catch (e) {
      console.error("[page] story lookup failed:", e instanceof Error ? e.name : e);
      return new Response(shell, { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }
  }
  return new Response(injectHead(shell, renderHead(page)), {
    status: page.status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=0, s-maxage=600, stale-while-revalidate=86400" },
  });
}
