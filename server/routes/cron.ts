import { Hono, type Context } from "hono";
import { timingSafeEqual } from "node:crypto";
import { processBatch } from "../lib/outbox.js";

/** Constant-time check of `Authorization: Bearer <CRON_SECRET>`. */
export function cronAuthorized(authHeader: string | null | undefined, secret: string | undefined): boolean {
  if (!secret || !authHeader || !authHeader.startsWith("Bearer ")) return false;
  const given = Buffer.from(authHeader.slice("Bearer ".length));
  const expected = Buffer.from(secret);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export const cronRoutes = new Hono();

async function run(c: Context) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return c.json({ error: "CRON_SECRET is not configured" }, 500); // fail closed
  if (!cronAuthorized(c.req.header("authorization"), secret)) return c.json({ error: "Unauthorized" }, 401);
  try {
    return c.json(await processBatch({ batchSize: 20 }));
  } catch (e) {
    console.error("[cron] retry-queue failed:", e instanceof Error ? e.message : e);
    return c.json({ error: "Retry run failed" }, 500);
  }
}
cronRoutes.get("/retry-queue", run);
cronRoutes.post("/retry-queue", run);
