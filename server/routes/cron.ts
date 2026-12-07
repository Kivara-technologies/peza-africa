import { Hono, type Context } from "hono";
import { timingSafeEqual } from "node:crypto";
import { processBatch } from "../lib/outbox.js";
import { syncMarketPrices } from "../lib/marketPrices.js";
import { runMaintenance } from "../lib/opportunityAutomation.js";

/** Constant-time check of `Authorization: Bearer <CRON_SECRET>`. */
export function cronAuthorized(authHeader: string | null | undefined, secret: string | undefined): boolean {
  if (!secret || !authHeader || !authHeader.startsWith("Bearer ")) return false;
  const given = Buffer.from(authHeader.slice("Bearer ".length));
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export const cronRoutes = new Hono();

const guarded = (name: string, job: (c: Context) => Promise<object>) => async (c: Context) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) return c.json({ error: "CRON_SECRET is not configured" }, 500); // fail closed
  if (!cronAuthorized(c.req.header("authorization"), secret)) return c.json({ error: "Unauthorized" }, 401);
  try {
    return c.json(await job(c));
  } catch (e) {
    console.error(`[cron] ${name} failed:`, e instanceof Error ? e.message : e);
    return c.json({ error: `${name} run failed` }, 500);
  }
};

const retryQueue = guarded("retry-queue", () => processBatch({ batchSize: 20 }));
cronRoutes.get("/retry-queue", retryQueue);
cronRoutes.post("/retry-queue", retryQueue);

// ?dry=1 reports what would be published without saving it.
cronRoutes.get("/market-prices", guarded("market-prices", (c) => syncMarketPrices({ dryRun: c.req.query("dry") === "1" })));

// Opportunities upkeep: expire listings, closing-soon reminders, link checks, alert digests.
const opportunities = guarded("opportunities", () => runMaintenance());
cronRoutes.get("/opportunities", opportunities);
cronRoutes.post("/opportunities", opportunities);
