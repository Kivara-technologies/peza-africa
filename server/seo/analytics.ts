// GA4 Data API: sessions, conversions and revenue by channel (read-only).

import { googleAccessToken, SCOPES } from "./google.js";

type Fetch = typeof fetch;
export interface Ga4ChannelRow { channel: string; sessions: number; purchases: number; revenue: number }

export async function fetchGa4Channels(opts: { startDate: string; endDate: string; env?: NodeJS.ProcessEnv; fetchImpl?: Fetch }): Promise<Ga4ChannelRow[]> {
  const env = opts.env ?? process.env;
  const property = env.GA4_PROPERTY_ID?.trim();
  if (!property) throw new Error("GA4_PROPERTY_ID is not set");
  const f = opts.fetchImpl ?? fetch;
  const token = await googleAccessToken([SCOPES.analytics], env, f);
  const res = await f(`https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(property)}:runReport`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      dateRanges: [{ startDate: opts.startDate, endDate: opts.endDate }],
      dimensions: [{ name: "sessionDefaultChannelGroup" }],
      metrics: [{ name: "sessions" }, { name: "ecommercePurchases" }, { name: "purchaseRevenue" }],
    }),
  });
  if (!res.ok) throw new Error(`GA4 report failed (${res.status})`);
  const data = (await res.json()) as { rows?: { dimensionValues: { value: string }[]; metricValues: { value: string }[] }[] };
  return (data.rows ?? []).map((r) => ({ channel: r.dimensionValues[0].value, sessions: Number(r.metricValues[0].value), purchases: Number(r.metricValues[1].value), revenue: Number(r.metricValues[2].value) }));
}
