// Pure helpers for the seller dashboard insights (no I/O). Used by the vendor
// router (server) and the Vendor page (app). Money is integer ngwee throughout.

/**
 * PEZA's commission on a seller's delivered sales, in basis points (100 = 1%).
 * 0 until the business sets its seller commission. Change it here only, so the
 * dashboard estimate and any later fee code read the same number.
 */
export const PEZA_COMMISSION_BPS = 0;

export const INSIGHT_PERIODS = [7, 30] as const;
export type InsightPeriod = (typeof INSIGHT_PERIODS)[number];

/** Africa/Lusaka is UTC+2 all year (no daylight saving). */
const LUSAKA_OFFSET_MS = 2 * 60 * 60 * 1000;

/** The Lusaka calendar day of an instant, as YYYY-MM-DD. */
export function lusakaDay(at: Date): string {
  return new Date(at.getTime() + LUSAKA_OFFSET_MS).toISOString().slice(0, 10);
}

/** The last `days` Lusaka days ending today, oldest first. */
export function lusakaDays(days: number, now: Date = new Date()): string[] {
  const today = Date.parse(`${lusakaDay(now)}T00:00:00Z`);
  return Array.from({ length: days }, (_, i) => new Date(today - (days - 1 - i) * 86_400_000).toISOString().slice(0, 10));
}

/** UTC instant at which the first of the last `days` Lusaka days starts. */
export function periodStart(days: number, now: Date = new Date()): Date {
  return new Date(Date.parse(`${lusakaDays(days, now)[0]}T00:00:00Z`) - LUSAKA_OFFSET_MS);
}

export interface DayPoint { day: string; revenueCents: number; units: number }

/** One point per day in `days`, zero where there were no sales. */
export function fillDaily(rows: { day: string; revenueCents: number; units: number }[], days: string[]): DayPoint[] {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  return days.map((day) => ({ day, revenueCents: byDay.get(day)?.revenueCents ?? 0, units: byDay.get(day)?.units ?? 0 }));
}

/** Split gross delivered sales into PEZA's fee and the seller's net, rounding the fee to the nearest ngwee. */
export function commissionSplit(grossCents: number, bps: number = PEZA_COMMISSION_BPS): { feeCents: number; netCents: number } {
  const feeCents = Math.round((grossCents * bps) / 10_000);
  return { feeCents, netCents: grossCents - feeCents };
}

export interface OrderExportRow {
  orderNumber: string;
  createdAt: Date | string;
  productName: string;
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
  itemStatus: string;
  orderStatus: string;
}

const kwacha = (cents: number) => (cents / 100).toFixed(2);

function csvCell(value: string | number): string {
  const s = String(value);
  // Quote anything with a comma, quote or line break; neutralise spreadsheet formulas.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** CSV of a seller's order lines: Lusaka local date and time, amounts in Kwacha (ZMW). */
export function ordersCsv(rows: OrderExportRow[]): string {
  const header = ["Order number", "Date (Lusaka)", "Product", "Quantity", "Unit price (ZMW)", "Line total (ZMW)", "Item status", "Order status"];
  const lines = rows.map((r) => {
    const at = new Date(new Date(r.createdAt).getTime() + LUSAKA_OFFSET_MS).toISOString();
    return [r.orderNumber, `${at.slice(0, 10)} ${at.slice(11, 16)}`, r.productName, r.quantity, kwacha(r.unitPriceCents), kwacha(r.lineTotalCents), r.itemStatus, r.orderStatus].map(csvCell).join(",");
  });
  return [header.join(","), ...lines].join("\r\n") + "\r\n";
}
