// SEO jobs against real Postgres (PGlite, every migration applied).
import { describe, it, expect } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb } from "./pgliteDb.js";
import { SCHEDULES, runJob, seedCatalogKeywords } from "../seo/engine.js";
import { rows } from "../lib/sql.js";

const { db } = await createTestDb();

describe("seedCatalogKeywords", () => {
  it("upserts all seeds in batches and is safe to re-run", async () => {
    await db.execute(sql`insert into products (name, price, image, category_slug, stock, is_active)
      select 'Test item ' || g, 100, '/x.jpg', (select slug from categories limit 1), 5, true from generate_series(1, 300) g`);
    const first = await seedCatalogKeywords(db);
    const seeds = Number(first.summary.seeds);
    expect(seeds).toBeGreaterThan(200);
    const [{ n }] = await rows<{ n: number }>(db, sql`select count(*)::int as n from seo_keywords`);
    expect(n).toBeGreaterThan(0);
    const again = await seedCatalogKeywords(db);
    expect(again.summary.seeds).toBe(seeds);
    const [{ m }] = await rows<{ m: number }>(db, sql`select count(*)::int as m from seo_keywords`);
    expect(m).toBe(n);
    const [{ orphans }] = await rows<{ orphans: number }>(db, sql`select count(*)::int as orphans from seo_keywords where cluster_id is null`);
    expect(orphans).toBe(0);
  });
});

describe("runJob", () => {
  it("closes a run the platform killed before starting the same job again", async () => {
    await db.execute(sql`insert into seo_job_runs (job, trigger, started_at) values ('keyword_seed', 'cron', now() - interval '1 day')`);
    await runJob(db, "keyword_seed", "manual", async () => ({ summary: {} }));
    const stuck = await rows<{ status: string }>(db, sql`select status from seo_job_runs where job = 'keyword_seed' and finished_at is null`);
    expect(stuck).toHaveLength(0);
    const [old] = await rows<{ status: string; error: string }>(db, sql`select status, error from seo_job_runs where job = 'keyword_seed' order by id limit 1`);
    expect(old.status).toBe("failed");
    expect(old.error).toMatch(/Timed out/);
  });

  it("runs product drafts first in the weekly schedule", () => {
    expect(SCHEDULES.weekly[0]).toBe("product_seo_proposals");
  });
});
