// Seller dashboard insights against a real Postgres (PGlite, every migration applied):
// a seller sees only their own items, money stays exact, days are Lusaka days.
import { describe, it, expect, beforeAll } from "vitest";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { createTestDb } from "./pgliteDb.js";
import { appRouter } from "../router.js";
import { rows } from "../lib/sql.js";
import { lusakaDay, ordersCsv } from "../../shared/sellerInsights.js";

type Db = Awaited<ReturnType<typeof createTestDb>>["db"];
let db: Db;
const users: Record<string, { id: string; role: string; name: string; email: string; phone: string | null; businessName: string | null }> = {};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const as = (who: string) => appRouter.createCaller({ user: users[who] as any, db: db as any, ip: `test-${who}` });

async function addUser(key: string, role = "customer") {
  const id = randomUUID();
  await db.execute(sql`insert into profiles (id, name, email, role, seller_status) values (${id}, ${key + " Phiri"}, ${key + "@example.test"}, ${role}, ${role === "vendor" ? "approved" : null})`);
  users[key] = { id, role, name: `${key} Phiri`, email: `${key}@example.test`, phone: null, businessName: null };
}
async function addProduct(vendor: string, name: string, price: string, stock: number) {
  const [p] = await rows<{ id: number }>(db, sql`insert into products (name, price, image, vendor_id, vendor, stock) values (${name}, ${price}, 'https://example.test/x.png', ${users[vendor].id}, ${vendor}, ${stock}) returning id`);
  return p.id;
}
let orderSeq = 0;
/** One order with one line. `hoursAgo` sets created_at (UTC timestamp, like production). */
async function addOrder(productId: number, name: string, qty: number, price: string, opts: { status?: string; item?: string; hoursAgo?: number } = {}) {
  const total = (Number(price) * qty).toFixed(2);
  const at = new Date(Date.now() - (opts.hoursAgo ?? 1) * 3_600_000).toISOString().replace("T", " ").slice(0, 19);
  const [o] = await rows<{ id: number }>(db, sql`insert into orders (user_id, order_number, subtotal, shipping, total, payment_method, status, created_at)
    values (${users.buyer.id}, ${"PZ-T" + ++orderSeq}, ${total}, '25.00', ${total}, 'CASH_ON_DELIVERY', ${opts.status ?? "processing"}, ${at}::timestamp) returning id`);
  await db.execute(sql`insert into order_items (order_id, product_id, product_name, price, quantity, total, fulfillment_status)
    values (${o.id}, ${productId}, ${name}, ${price}, ${qty}, ${total}, ${opts.item ?? "pending"})`);
}

beforeAll(async () => {
  ({ db } = await createTestDb());
  await addUser("seller", "vendor");
  await addUser("other", "vendor");
  await addUser("buyer");
  const phone = await addProduct("seller", "Tecno Spark 20", "2499.99", 2);
  const oil = await addProduct("seller", "Cooking oil 2L", "89.50", 40);
  const rival = await addProduct("other", "Rival kettle", "350.00", 1);
  await addOrder(phone, "Tecno Spark 20", 1, "2499.99", { status: "delivered", item: "delivered", hoursAgo: 2 });
  await addOrder(oil, "Cooking oil 2L", 3, "89.50", { item: "packed", hoursAgo: 30 });
  await addOrder(oil, "Cooking oil 2L", 1, "89.50", { status: "cancelled", item: "cancelled", hoursAgo: 5 });
  await addOrder(oil, "Cooking oil 2L", 2, "89.50", { status: "pending", hoursAgo: 3 }); // not a sale yet
  await addOrder(oil, "Cooking oil 2L", 5, "89.50", { status: "delivered", item: "delivered", hoursAgo: 24 * 20 }); // outside 7 days
  await addOrder(rival, "Rival kettle", 4, "350.00", { status: "delivered", item: "delivered" });
}, 60_000);

describe("vendor.insights", () => {
  it("totals only this seller's sales in the period, in exact ngwee", async () => {
    const r = await as("seller").vendor.insights({ days: 7 });
    expect(r.daily).toHaveLength(7);
    expect(r.salesCents).toBe(249999 + 3 * 8950);
    expect(r.units).toBe(4);
    expect(r.orders).toBe(2);
    expect(r.topByRevenue.map((p) => p.name)).toEqual(["Tecno Spark 20", "Cooking oil 2L"]);
    expect(r.topByUnits[0]).toEqual({ name: "Cooking oil 2L", units: 3, revenueCents: 26850 });
    expect(r.cancelled).toEqual({ items: 1, valueCents: 8950 });
    expect(r.earnings).toEqual({ deliveredCents: 249999, commissionBps: 0, feeCents: 0, netCents: 249999 });
    expect(r.lowStock.products.map((p) => p.name)).toEqual(["Tecno Spark 20"]);
  });

  it("puts each sale on its Lusaka day", async () => {
    const r = await as("seller").vendor.insights({ days: 7 });
    const today = lusakaDay(new Date());
    const twoHoursAgo = lusakaDay(new Date(Date.now() - 2 * 3_600_000));
    expect(r.daily.at(-1)!.day).toBe(today);
    expect(r.daily.find((d) => d.day === twoHoursAgo)!.revenueCents).toBeGreaterThanOrEqual(249999);
  });

  it("widens to 30 days", async () => {
    const r = await as("seller").vendor.insights({ days: 30 });
    expect(r.daily).toHaveLength(30);
    expect(r.units).toBe(9);
    expect(r.earnings.deliveredCents).toBe(249999 + 5 * 8950);
  });

  it("never shows another seller's sales", async () => {
    const r = await as("other").vendor.insights({ days: 30 });
    expect(r.salesCents).toBe(140000);
    expect(r.topByRevenue.map((p) => p.name)).toEqual(["Rival kettle"]);
  });

  it("refuses a period other than 7 or 30 days", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(as("seller").vendor.insights({ days: 90 as any })).rejects.toThrow();
  });
});

describe("vendor.exportOrders", () => {
  it("returns only this seller's lines, newest first, and makes a CSV", async () => {
    const r = await as("seller").vendor.exportOrders();
    expect(r.truncated).toBe(false);
    expect(r.rows).toHaveLength(5);
    expect(r.rows.every((x) => x.productName !== "Rival kettle")).toBe(true);
    expect(r.rows[0]).toMatchObject({ productName: "Tecno Spark 20", quantity: 1, unitPriceCents: 249999, lineTotalCents: 249999, itemStatus: "delivered", orderStatus: "delivered" });
    expect(r.rows[1]).toMatchObject({ productName: "Cooking oil 2L", quantity: 2, itemStatus: "pending", orderStatus: "pending" });
    expect(Number.isNaN(Date.parse(r.rows[0].createdAt))).toBe(false);
    const csv = ordersCsv(r.rows);
    expect(csv.split("\r\n").filter(Boolean)).toHaveLength(6);
    expect(csv).toContain("Tecno Spark 20,1,2499.99,2499.99,delivered,delivered");
  });
});
