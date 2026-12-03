import { describe, it, expect, beforeEach, vi } from "vitest";

const processBatch = vi.fn();
vi.mock("../lib/outbox.js", () => ({ processBatch: (...a: unknown[]) => processBatch(...a) }));
vi.mock("../lib/marketPrices.js", () => ({ syncMarketPrices: vi.fn() }));

const { cronRoutes, cronAuthorized } = await import("./cron.js");

describe("cronAuthorized", () => {
  it("requires an exact Bearer secret", () => {
    expect(cronAuthorized("Bearer s3cret", "s3cret")).toBe(true);
    expect(cronAuthorized("Bearer s3cre", "s3cret")).toBe(false);
    expect(cronAuthorized("s3cret", "s3cret")).toBe(false);
    expect(cronAuthorized(undefined, "s3cret")).toBe(false);
    expect(cronAuthorized("Bearer ", "")).toBe(false);
    expect(cronAuthorized("Bearer anything", undefined)).toBe(false);
  });
});

describe("/cron/retry-queue", () => {
  beforeEach(() => { processBatch.mockReset(); process.env.CRON_SECRET = "s3cret"; });
  it("fails closed (500) when CRON_SECRET is not set", async () => {
    delete process.env.CRON_SECRET;
    expect((await cronRoutes.request("/retry-queue")).status).toBe(500);
    expect(processBatch).not.toHaveBeenCalled();
  });
  it("401 without or with a wrong header and does no work", async () => {
    expect((await cronRoutes.request("/retry-queue")).status).toBe(401);
    expect((await cronRoutes.request("/retry-queue", { headers: { authorization: "Bearer nope" } })).status).toBe(401);
    expect(processBatch).not.toHaveBeenCalled();
  });
  it("200 with the right header (GET and POST) and returns the batch result", async () => {
    processBatch.mockResolvedValue({ processed: 2, sent: 2, failed: 0, dead: 0, remaining: 0 });
    for (const method of ["GET", "POST"]) {
      const res = await cronRoutes.request("/retry-queue", { method, headers: { authorization: "Bearer s3cret" } });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ processed: 2, sent: 2 });
    }
  });
  it("returns a clean 500 (no stack) if the run throws", async () => {
    processBatch.mockRejectedValue(new Error("db down: secret detail"));
    const res = await cronRoutes.request("/retry-queue", { headers: { authorization: "Bearer s3cret" } });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toMatch(/secret detail/);
  });
});
