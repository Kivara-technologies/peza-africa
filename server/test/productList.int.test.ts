// product.list with a category filter: a parent category also lists products filed under its
// sub-categories, done in a single query (one network round trip instead of three).
import { describe, it, expect, beforeAll } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb } from "./pgliteDb.js";
import { appRouter } from "../router.js";

type Db = Awaited<ReturnType<typeof createTestDb>>["db"];
let db: Db;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anon = () => appRouter.createCaller({ user: null, db: db as any, ip: "test-anon" });

beforeAll(async () => {
  ({ db } = await createTestDb());
  await db.execute(sql`insert into categories (name, slug) values ('Beauty', 'tst-beauty'), ('Phones', 'tst-phones')`);
  await db.execute(sql`insert into categories (name, slug, parent_id) values ('Mens perfume', 'tst-mens-perfume', (select id from categories where slug = 'tst-beauty'))`);
  await db.execute(sql`insert into products (name, price, image, category_slug) values
    ('Lip gloss', '50', 'x.jpg', 'tst-beauty'),
    ('Cologne', '300', 'x.jpg', 'tst-mens-perfume'),
    ('Tecno phone', '2000', 'x.jpg', 'tst-phones')`);
});

describe("product.list category filter", () => {
  it("a parent category includes its sub-categories", async () => {
    const names = (await anon().product.list({ category: "tst-beauty" })).map((p) => p.name).sort();
    expect(names).toEqual(["Cologne", "Lip gloss"]);
  });
  it("a leaf or unrelated category only returns its own products", async () => {
    expect((await anon().product.list({ category: "tst-mens-perfume" })).map((p) => p.name)).toEqual(["Cologne"]);
    expect((await anon().product.list({ category: "tst-phones" })).map((p) => p.name)).toEqual(["Tecno phone"]);
  });
  it("an unknown category returns nothing, and no category returns everything", async () => {
    expect(await anon().product.list({ category: "nope" })).toEqual([]);
    expect((await anon().product.list({})).length).toBeGreaterThanOrEqual(3);
  });
});
