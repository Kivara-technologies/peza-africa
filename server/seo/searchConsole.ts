// Google Search Console: real queries, clicks, impressions and positions.

import { googleAccessToken, SCOPES } from "./google.js";

type Fetch = typeof fetch;
export interface GscRow { date: string; query: string; page: string; clicks: number; impressions: number; ctr: number; position: number }

export const gscSite = (env: NodeJS.ProcessEnv = process.env) => env.GSC_SITE_URL?.trim() || "sc-domain:peza.africa";

export async function fetchSearchAnalytics(opts: { startDate: string; endDate: string; env?: NodeJS.ProcessEnv; fetchImpl?: Fetch; rowLimit?: number }): Promise<GscRow[]> {
  const env = opts.env ?? process.env;
  const f = opts.fetchImpl ?? fetch;
  const token = await googleAccessToken([SCOPES.searchConsole], env, f);
  const out: GscRow[] = [];
  const pageSize = Math.min(opts.rowLimit ?? 25000, 25000);
  for (let startRow = 0; startRow < (opts.rowLimit ?? 25000); startRow += pageSize) {
    const res = await f(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(gscSite(env))}/searchAnalytics/query`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ startDate: opts.startDate, endDate: opts.endDate, dimensions: ["date", "query", "page"], rowLimit: pageSize, startRow, dataState: "final" }),
    });
    if (!res.ok) throw new Error(`Search Console query failed (${res.status})`);
    const data = (await res.json()) as { rows?: { keys: string[]; clicks: number; impressions: number; ctr: number; position: number }[] };
    const rows = data.rows ?? [];
    out.push(...rows.map((r) => ({ date: r.keys[0], query: r.keys[1], page: r.keys[2], clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position })));
    if (rows.length < pageSize) break;
  }
  return out;
}

/** Cheap call that proves the service account can read the property. */
export async function checkSearchConsole(env: NodeJS.ProcessEnv = process.env, fetchImpl: Fetch = fetch): Promise<{ ok: boolean; detail: string }> {
  try {
    const token = await googleAccessToken([SCOPES.searchConsole], env, fetchImpl);
    const res = await fetchImpl(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(gscSite(env))}`, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) return { ok: false, detail: res.status === 403 ? "Service account has no access to this property" : `HTTP ${res.status}` };
    const data = (await res.json()) as { permissionLevel?: string };
    return { ok: true, detail: `Access: ${data.permissionLevel ?? "unknown"}` };
  } catch (e) { return { ok: false, detail: e instanceof Error ? e.message : "error" }; }
}
