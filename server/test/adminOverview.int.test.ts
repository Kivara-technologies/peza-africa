// Admin overview: day buckets must follow Africa/Lusaka (UTC+2), not UTC.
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

describe("admin.overview", () => {
  it("counts orders on the Lusaka calendar day and returns 14 contiguous days", async () => {
    const adminId = randomUUID(), buyerId = randomUUID();
    await db.execute(sql`insert into profiles (id, name, email, role) values (${adminId}, 'Admin', 'admin@example.test', 'admin'), (${buyerId}, 'Buyer', 'buyer@example.test', 'customer')`);

    // Placed 23:30 UTC on the previous UTC day = 01:30 today in Lusaka, so it belongs to "today".
    const { d: today } = (await one<{ d: string }>(db, sql`select (now() at time zone 'Africa/Lusaka')::date::text as d`))!;
    await db.execute(sql`insert into orders (user_id, order_number, subtotal, shipping, total, payment_method, status, created_at)
      values (${buyerId}, 'ORD-TZ-1', 100, 0, 100, 'cod', 'processing', (${today}::date - 1)::timestamp + interval '23 hours 30 minutes')`);

    const caller = appRouter.createCaller({ user: { id: adminId, role: "admin" } as never, db: db as never, ip: "t-admin" });
    const o = await caller.admin.overview();
    expect(o.series).toHaveLength(14);
    expect(o.series.at(-1)?.day).toBe(today);
    expect(o.series.at(-1)?.revenue).toBe(100);
    expect(o.kpis.ordersToday).toBe(1);
  });
});
