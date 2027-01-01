// The visitor feed: each visit's path and taps, without staff browsing.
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
const { trackRoutes } = await import("../routes/track.js");
const { clickLabel } = await import("../../shared/attribution.js");

describe("insights.visitors", () => {
  it("records a tap and shows it in that visitor's path", async () => {
    const adminId = randomUUID();
    await db.execute(sql`insert into profiles (id, name, email, role) values (${adminId}, 'Admin', 'admin@example.test', 'admin')`);
    const base = { v: 1, visitorId: randomUUID(), sessionId: randomUUID(), refCode: "K7Q2MX", device: "mobile",
      touch: { channelGroup: "direct", source: null, medium: null, campaign: null, term: null, content: null, clickIdType: null, clickId: null, referrerHost: null, landingPath: "/" } };
    for (const event of [{ type: "page_view", path: "/" }, { type: "click", path: "/", label: "Shop now" }]) {
      await trackRoutes.request("/", { method: "POST", body: JSON.stringify({ ...base, event }), headers: { "content-type": "application/json" } });
    }
    const caller = appRouter.createCaller({ user: { id: adminId, role: "admin" } as never, db: db as never, ip: "t-admin" });
    const out = await caller.insights.visitors({ days: 1 });
    expect(out.visits).toHaveLength(1);
    expect(out.visits[0].live).toBe(true);
    expect(out.visits[0].steps.map((s) => s.type)).toEqual(["page_view", "click"]);
    expect(out.taps).toEqual([{ label: "Shop now", path: "/", taps: 1, people: 1 }]);
  });
  it("never keeps emails, phone numbers or private pages", () => {
    expect(clickLabel("a@b.com", "/")).toBeNull();
    expect(clickLabel("+260 97 1234567", "/")).toBeNull();
    expect(clickLabel("12 Kabulonga Road", "/checkout")).toBeNull();
    expect(clickLabel("  Add to   cart ", "/product/7")).toBe("Add to cart");
  });
});
