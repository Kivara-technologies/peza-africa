// The product approval rules, enforced by the database itself (migration 0030).
// Everything below writes straight to the table, the way a hostile or buggy client would.
import { describe, it, expect, beforeAll } from "vitest";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { createTestDb } from "./pgliteDb.js";
import { rows } from "../lib/sql.js";

type Db = Awaited<ReturnType<typeof createTestDb>>["db"];
let db: Db;
let admin: string;

async function seller(trusted = false) {
  const id = randomUUID();
  await db.execute(sql`insert into profiles (id, name, role, seller_status, trusted_seller) values (${id}, 'Seller', 'vendor', 'approved', ${trusted})`);
  return id;
}
async function add(vendor: string | null, over: Record<string, unknown> = {}) {
  const [p] = await rows<{ id: number }>(db, sql`insert into products (name, price, image, vendor_id, vendor, status, featured, is_deal, rating, review_count, is_active)
    values ('Item', '10', 'https://example.test/a.png', ${vendor}, 'v', ${(over.status as string) ?? "approved"}, ${(over.featured as boolean) ?? false}, ${(over.isDeal as boolean) ?? false}, ${(over.rating as number) ?? 0}, ${(over.reviews as number) ?? 0}, ${(over.active as boolean) ?? true}) returning id`);
  return p.id;
}
const get = async (id: number) => (await rows<Record<string, unknown>>(db, sql`select status, is_active, featured, is_deal, rating, review_count, auto_published, reviewed_by, name, price, stock from products where id = ${id}`))[0];
/** What the admin console does: one transaction that switches the moderator flag on. */
async function moderate(fn: (tx: Pick<Db, "execute">) => Promise<void>) {
  await db.transaction(async (tx) => { await tx.execute(sql`select set_config('peza.moderator', 'on', true)`); await fn(tx); });
}
const approve = (id: number) => moderate(async (tx) => { await tx.execute(sql`update products set status = 'approved', reviewed_by = ${admin}, reviewed_at = now() where id = ${id}`); });
const trusted = async (id: string) => (await rows<{ t: boolean }>(db, sql`select trusted_seller as t from profiles where id = ${id}`))[0].t;

beforeAll(async () => {
  ({ db } = await createTestDb());
  admin = randomUUID();
  await db.execute(sql`insert into profiles (id, name, role) values (${admin}, 'Admin', 'admin')`);
}, 60_000);

describe("products.status guard", () => {
  it("a new vendor product is pending, whatever the writer asked for", async () => {
    const v = await seller();
    const p = await get(await add(v, { status: "approved", featured: true, isDeal: true, rating: 5, reviews: 99 }));
    expect(p).toMatchObject({ status: "pending", featured: false, is_deal: false, auto_published: false });
    expect(Number(p.rating)).toBe(0);
    expect(p.review_count).toBe(0);
  });

  it("a vendor cannot approve their own product, directly or by sneaking fields in", async () => {
    const id = await add(await seller());
    await db.execute(sql`update products set status = 'approved', reviewed_by = ${admin}, auto_published = true, featured = true where id = ${id}`);
    expect(await get(id)).toMatchObject({ status: "pending", reviewed_by: null, auto_published: false, featured: false });
  });

  it("a vendor can hide a product but not re-enable one an admin hid", async () => {
    const id = await add(await seller());
    await approve(id);
    await db.execute(sql`update products set is_active = false where id = ${id}`);
    expect((await get(id))!.is_active).toBe(false);
    await db.execute(sql`update products set is_active = true where id = ${id}`);
    expect((await get(id))!.is_active).toBe(false);
    await moderate(async (tx) => { await tx.execute(sql`update products set is_active = true where id = ${id}`); });
    expect((await get(id))!.is_active).toBe(true);
  });

  it("an untrusted seller editing what shoppers see sends an approved product back to review; price and stock do not", async () => {
    const id = await add(await seller());
    await approve(id);
    await db.execute(sql`update products set price = '12', stock = 7 where id = ${id}`);
    expect(await get(id)).toMatchObject({ status: "approved", stock: 7 });
    await db.execute(sql`update products set name = 'Different thing' where id = ${id}`);
    expect((await get(id))!.status).toBe("pending");
  });

  it("an edited rejected product is resubmitted, never auto-approved", async () => {
    const id = await add(await seller(true));
    await moderate(async (tx) => { await tx.execute(sql`update products set status = 'rejected', reviewed_by = ${admin} where id = ${id}`); });
    await db.execute(sql`update products set description = 'Fixed' where id = ${id}`);
    expect((await get(id))!.status).toBe("pending");
  });

  it("PEZA's own stock (no vendor) is untouched", async () => {
    const id = await add(null, { featured: true });
    await db.execute(sql`update products set featured = false, stock = 3 where id = ${id}`);
    expect(await get(id)).toMatchObject({ status: "approved", featured: false });
  });
});

describe("trusted sellers", () => {
  it("become trusted after 3 admin approvals, then publish automatically", async () => {
    const v = await seller();
    const ids = [await add(v), await add(v), await add(v)];
    await approve(ids[0]); await approve(ids[1]);
    expect(await trusted(v)).toBe(false);
    await approve(ids[2]);
    expect(await trusted(v)).toBe(true);
    const next = await get(await add(v));
    expect(next).toMatchObject({ status: "approved", auto_published: true });
  });

  it("do not count products that were live before approvals existed", async () => {
    const v = await seller();
    // Grandfathered: approved, but never reviewed by an admin.
    for (let i = 0; i < 3; i++) await moderate(async (tx) => { await tx.execute(sql`insert into products (name, price, image, vendor_id, vendor, status) values ('Old', '5', 'https://example.test/o.png', ${v}, 'v', 'approved')`); });
    const ids = [await add(v), await add(v)];
    await approve(ids[0]); await approve(ids[1]);
    expect(await trusted(v)).toBe(false);
    await approve(await add(v));
    expect(await trusted(v)).toBe(true);
  });

  it("an admin can remove trust, and it is not quietly granted back", async () => {
    const v = await seller(true);
    await db.execute(sql`update profiles set trusted_seller = false, trust_revoked_at = now() where id = ${v}`);
    const ids = [await add(v), await add(v), await add(v)];
    expect((await get(ids[0]))!.status).toBe("pending");
    for (const id of ids) await approve(id);
    expect(await trusted(v)).toBe(false);
    await db.execute(sql`update profiles set trusted_seller = true, trust_revoked_at = null where id = ${v}`);
    expect((await get(await add(v)))!.status).toBe("approved");
  });

  it("a trusted seller who is suspended does not auto-publish", async () => {
    const v = await seller(true);
    await db.execute(sql`update profiles set seller_status = 'suspended' where id = ${v}`);
    expect((await get(await add(v)))!.status).toBe("pending");
  });
});
