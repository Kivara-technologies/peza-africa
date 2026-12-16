import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { deadline } from "./deadline";

describe("deadline", () => {
  const app = new Hono();
  app.use("*", deadline(20));
  app.get("/fast", (c) => c.text("ok"));
  app.get("/hung", () => new Promise<Response>(() => {}));

  it("leaves quick requests alone", async () => {
    expect((await app.request("/fast")).status).toBe(200);
  });

  it("answers 503 and logs the path, without the query string", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await app.request("/hung?input=secret")).status).toBe(503);
    expect(log.mock.calls[0][0]).toContain("GET /hung still running");
    expect(log.mock.calls[0][0]).not.toContain("secret");
    log.mockRestore();
  });
});
