// The seller journey end to end against a real Postgres (PGlite, every migration applied):
// apply -> admin approves (role, pilot) -> add products -> admin approves 3 -> trusted -> auto-publish -> trust removed.
import { describe, it, expect, beforeAll } from "vitest";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { createTestDb } from "./pgliteDb.js";
import { appRouter } from "../router.js";
import { rows } from "../lib/sql.js";

type Db = Awaited<ReturnType<typeof createTestDb>>["db"];
let db: Db;
type U = { id: string; role: string; name: string; email: string | null; phone: string | null };
const users: Record<string, U> = {};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const as = (who: string) => appRouter.createCaller({ user: users[who] as any, db: db as any, ip: `ip-${who}` });

async function addUser(key: string, role = "customer") {
  const id = randomUUID();
  await db.execute(sql`insert into profiles (id, name, email, role) values (${id}, ${key}, ${key + "@example.test"}, ${role})`);
  users[key] = { id, role, name: key, email: `${key}@example.test`, phone: null };
}
const profile = async (key: string) => (await rows<Record<string, unknown>>(db, sql`select role, seller_status, seller_area, city, phone, pilot_cohort, pilot_ends_at, trusted_seller, signup_method, seller_reviewed_by from profiles where id = ${users[key].id}`))[0];
const apply = (who: string, over: Record<string, unknown> = {}) => as(who).vendor.applyAsSeller({ businessName: `${who} Store`, businessType: "Phones & electronics", phone: "097 123 4567", city: "Lusaka", area: "Kabulonga", ...over });
const product = (who: string, name: string) => as(who).vendor.addProduct({ name, price: 100, image: "https://example.test/p.png", categorySlug: "electronics", stock: 5 });

beforeAll(async () => {
  ({ db } = await createTestDb());
  await addUser("admin", "admin");
  await addUser("sam");
  await addUser("buyer");
}, 60_000);

describe("applying", () => {
  it("saves the application as pending with a +260 number and the Lusaka area", async () => {
    await apply("sam", { phone: "0971234567" });
    expect(await profile("sam")).toMatchObject({ seller_status: "pending", phone: "+260971234567", seller_area: "Kabulonga", city: "Lusaka", role: "customer" });
    const [a] = await rows<{ at: unknown }>(db, sql`select seller_applied_at as at from profiles where id = ${users.sam.id}`);
    expect(a.at).toBeTruthy();
  });
  it("tells admins in the app", async () => {
    const n = await rows<{ title: string }>(db, sql`select title from notifications where user_id = ${users.admin.id}`);
    expect(n.map((x) => x.title)).toContain("New seller application");
  });
  it("needs an area for Lusaka and a real phone number", async () => {
    await expect(apply("buyer", { area: undefined })).rejects.toThrow(/area/i);
    await expect(apply("buyer", { phone: "123456789" })).rejects.toThrow(/valid Zambian/i);
  });
  it("can't add products until approved", async () => {
    await expect(product("sam", "Phone")).rejects.toThrow(/review|Apply/i);
  });
});

describe("admin review", () => {
  it("only admins review sellers", async () => {
    await expect(as("sam").admin.reviewSeller({ userId: users.sam.id, decision: "approve" })).rejects.toThrow(/Admin/);
  });
  it("approving makes them a vendor, records who and when, and tags the pilot", async () => {
    const r = await as("admin").admin.reviewSeller({ userId: users.sam.id, decision: "approve", note: "Looks good" });
    expect(r).toMatchObject({ status: "approved", pilot: true });
    expect(await profile("sam")).toMatchObject({ role: "vendor", seller_status: "approved", pilot_cohort: "lusaka-pilot-50", seller_reviewed_by: users.admin.id });
  });
  it("gives the pilot to the first 50 Lusaka sellers only, never to admins or other towns", async () => {
    await db.execute(sql`update profiles set pilot_cohort = 'lusaka-pilot-50' where id in (select id from profiles where id <> ${users.sam.id} and id <> ${users.admin.id} limit 0)`);
    // Fill 48 more slots (sam holds one) with raw rows, then approve three more people.
    for (let i = 0; i < 48; i++) await db.execute(sql`insert into profiles (id, name, role, seller_status, city, pilot_cohort) values (${randomUUID()}, ${"filler" + i}, 'vendor', 'approved', 'Lusaka', 'lusaka-pilot-50')`);
    await addUser("late1"); await addUser("late2"); await addUser("ndola");
    await apply("late1"); await apply("ndola", { city: "Ndola", area: undefined }); await apply("late2");
    expect((await as("admin").admin.reviewSeller({ userId: users.ndola.id, decision: "approve" })).pilot).toBe(false);
    expect((await as("admin").admin.reviewSeller({ userId: users.late1.id, decision: "approve" })).pilot).toBe(true);   // the 50th
    expect((await as("admin").admin.reviewSeller({ userId: users.late2.id, decision: "approve" })).pilot).toBe(false);  // the 51st
    const [n] = await rows<{ n: number }>(db, sql`select count(*)::int as n from profiles where pilot_cohort = 'lusaka-pilot-50'`);
    expect(n.n).toBe(50);
  });
});

describe("products and trust", () => {
  const ids: number[] = [];
  it("a new seller's first product waits for approval and is not public", async () => {
    const p = await product("sam", "Tecno Spark");
    ids.push(p.id);
    expect(p).toMatchObject({ status: "pending", autoPublished: false });
    const pub = await as("buyer").product.list({} as never).catch(() => null);
    const names = JSON.stringify(pub);
    expect(names).not.toContain("Tecno Spark");
    expect((await as("admin").admin.badges()).products).toBeGreaterThan(0);
  });
  it("a rejection needs a reason, and an edited product is checked again", async () => {
    await expect(as("admin").admin.reviewProduct({ id: ids[0], decision: "reject" })).rejects.toThrow(/reason/i);
    await as("admin").admin.reviewProduct({ id: ids[0], decision: "reject", note: "Photo is blurry" });
    expect((await as("sam").vendor.myProducts()).find((x) => x.id === ids[0])).toMatchObject({ status: "rejected", reviewNote: "Photo is blurry" });
    await as("sam").vendor.updateProduct({ id: ids[0], name: "Tecno Spark 20" });
    expect((await as("sam").vendor.myProducts()).find((x) => x.id === ids[0])!.status).toBe("pending");
  });
  it("three admin approvals make the seller trusted", async () => {
    ids.push((await product("sam", "Infinix Hot")).id, (await product("sam", "Itel A60")).id);
    let last;
    for (const id of ids) last = await as("admin").admin.reviewProduct({ id, decision: "approve" });
    expect(last).toMatchObject({ status: "approved", nowTrusted: true });
    expect(await profile("sam")).toMatchObject({ trusted_seller: true });
    expect(await as("sam").vendor.trust()).toMatchObject({ trusted: true, approvedByPeza: 3, needed: 0 });
  });
  it("then new products go live by themselves and show in the admin auto-published list", async () => {
    const p = await product("sam", "Samsung A15");
    expect(p).toMatchObject({ status: "approved", autoPublished: true });
    const list = await as("admin").admin.autoPublished();
    expect(list.map((x) => x.name)).toContain("Samsung A15");
    expect(list[0]).toMatchObject({ seller: "sam Store", trusted: true });
  });
  it("the seller can unpublish and republish their own product, but not someone else's", async () => {
    const mine = (await as("sam").vendor.myProducts())[0];
    await as("sam").vendor.setHidden({ id: mine.id, hidden: true });
    expect((await as("sam").vendor.myProducts()).find((x) => x.id === mine.id)!.sellerHidden).toBe(true);
    await as("sam").vendor.setHidden({ id: mine.id, hidden: false });
    await as("admin").admin.reviewSeller({ userId: users.buyer.id, decision: "approve" }).catch(() => null);
    await expect(as("buyer").vendor.setHidden({ id: mine.id, hidden: true })).rejects.toThrow();
  });
  it("an admin can unpublish any product; the seller cannot undo it", async () => {
    const [p] = await as("admin").admin.autoPublished();
    await as("admin").admin.unpublishProduct({ id: p.id, note: "Wrong category" });
    await db.execute(sql`update products set is_active = true where id = ${p.id}`);
    expect((await rows<{ a: boolean }>(db, sql`select is_active as a from products where id = ${p.id}`))[0].a).toBe(false);
    await as("admin").admin.updateProduct({ id: p.id, isActive: true });
    expect((await rows<{ a: boolean }>(db, sql`select is_active as a from products where id = ${p.id}`))[0].a).toBe(true);
  });
  it("removing trusted status sends the next product back to review", async () => {
    await as("admin").admin.setSellerTrust({ userId: users.sam.id, trusted: false });
    expect(await profile("sam")).toMatchObject({ trusted_seller: false });
    expect((await product("sam", "Nokia 105")).status).toBe("pending");
    await expect(as("sam").admin.setSellerTrust({ userId: users.sam.id, trusted: true })).rejects.toThrow(/Admin/);
  });
});
