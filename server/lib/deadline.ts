import type { MiddlewareHandler } from "hono";

/**
 * Answers before Vercel's 30 s limit kills the function, and records which route hung.
 * The platform's own timeout log does not say, and Hobby keeps logs for only an hour.
 * The work is not cancelled, so a write may still complete after the 503.
 */
export const deadline = (ms = 25_000): MiddlewareHandler => async (c, next) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), ms); });
  try {
    if ((await Promise.race([next(), late])) !== "late") return;
    // Path only: tRPC puts procedure names there; inputs live in the query string or body.
    console.error(`[deadline] ${c.req.method} ${c.req.path} still running after ${ms} ms`);
    c.res = c.json({ error: "The server took too long. Please try again." }, 503);
  } finally {
    clearTimeout(timer);
  }
};
