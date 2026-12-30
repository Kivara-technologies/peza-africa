import { describe, it, expect, vi } from "vitest";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";

vi.mock("../../db/index.js", async () => {
  const { createTestDb } = await import("./pgliteDb.js");
  const schema = await import("../../db/schema.js");
  return { db: (await createTestDb()).db, schema };
});

const { db } = await import("../../db/index.js");
const { appRouter } = await import("../router.js");
const { one } = await import("../lib/sql.js");
const { isBot } = await import("../routes/track.js");
const { campaignLink } = await import("../../shared/campaignLink.js");

async function visit(device: string, events: [string, number?, string?][], opts: { profileId?: string; campaign?: string } = {}) {
  const id = randomUUID();
  await db.execute(sql`insert into attribution_sessions (id, visitor_id, ref_code, channel_group, device, landing_path, profile_id, campaign)
    values (${id}, ${randomUUID()}, ${id.slice(0, 8)}, 'direct', ${device}, '/', ${opts.profileId ?? null}, ${opts.campaign ?? null})`);
  for (const [type, productId, path] of events)
    await db.execute(sql`insert into attribution_events (session_id, type, product_id, path) values (${id}, ${type}, ${productId ?? null}, ${path ?? null})`);
}

describe("insights.report", () => {
  it("counts shoppers, leaves out crawlers and staff, and ranks products", async () => {
    const adminId = randomUUID();
    await db.execute(sql`insert into profiles (id, name, email, role) values (${adminId}, 'Admin', 'a@example.test', 'admin')`);
    const p = (await one<{ id: number }>(db, sql`insert into products (name, slug, price, image, vendor, stock, status, is_active) values ('Seat cover', 'seat-cover', 380, 'x.jpg', 'PEZA', 3, 'approved', true) returning id`))!;

    await visit("mobile", [["product_view", p.id], ["wa_click", p.id], ["page_view", undefined, "/shop?q=laptop"]], { campaign: "jan" });
    await visit("mobile", [["page_view"]]);
    await visit("desktop", [["product_view", p.id]]); // crawler-like: one desktop page, no referrer
    await visit("desktop", [["product_view", p.id], ["add_to_cart", p.id]], { profileId: adminId }); // staff

    const caller = appRouter.createCaller({ user: { id: adminId, role: "admin" } as never, db: db as never, ip: "t" });
    const r = await caller.insights.report({ days: 7 });
    expect(r.totals).toMatchObject({ visitors: 2, productViews: 1, whatsapp: 1, carts: 0 });
    expect(r.automated).toBe(1);
    expect(r.series).toHaveLength(7);
    expect(r.products).toEqual([expect.objectContaining({ id: p.id, views: 1, whatsapp: 1, stock: 3 })]);
    expect(r.searches).toEqual([{ term: "laptop", searches: 1, matches: 0 }]);
    expect(r.campaigns[0]).toMatchObject({ campaign: "jan", visitors: 1, interested: 1 });
    await expect(appRouter.createCaller({ user: { id: randomUUID(), role: "customer" } as never, db: db as never, ip: "t2" }).insights.report({ days: 7 })).rejects.toThrow(/Admin/);
  }, 60_000);

  it("spots bots without blocking Cubot phones, and builds share links", () => {
    expect(isBot("Mozilla/5.0 (compatible; Googlebot/2.1)")).toBe(true);
    expect(isBot("Mozilla/5.0 (Linux; Android 10; CUBOT NOTE 20) Mobile Safari")).toBe(false);
    expect(isBot(undefined)).toBe(false);
    expect(campaignLink("/product/3", "whatsapp", "January Offers!")).toBe("https://shop.peza.africa/product/3?utm_source=whatsapp&utm_medium=social&utm_campaign=january-offers");
  });
});
