import { describe, it, expect } from "vitest";
import { lusakaDay, lusakaDays, periodStart, fillDaily, commissionSplit, ordersCsv } from "./sellerInsights";

describe("Lusaka days", () => {
  it("rolls over at midnight Lusaka (22:00 UTC)", () => {
    expect(lusakaDay(new Date("2026-12-09T21:59:00Z"))).toBe("2026-12-09");
    expect(lusakaDay(new Date("2026-12-09T22:00:00Z"))).toBe("2026-12-10");
  });
  it("lists the last N days oldest first, ending today", () => {
    expect(lusakaDays(3, new Date("2026-12-01T23:30:00Z"))).toEqual(["2026-11-30", "2026-12-01", "2026-12-02"]);
  });
  it("starts the period at Lusaka midnight of the first day", () => {
    expect(periodStart(7, new Date("2026-12-09T10:00:00Z")).toISOString()).toBe("2026-12-02T22:00:00.000Z");
  });
});

describe("fillDaily", () => {
  it("fills missing days with zero", () => {
    expect(fillDaily([{ day: "2026-12-02", revenueCents: 5000, units: 2 }], ["2026-12-01", "2026-12-02"])).toEqual([
      { day: "2026-12-01", revenueCents: 0, units: 0 },
      { day: "2026-12-02", revenueCents: 5000, units: 2 },
    ]);
  });
});

describe("commissionSplit", () => {
  it("takes nothing at 0 bps", () => expect(commissionSplit(123456, 0)).toEqual({ feeCents: 0, netCents: 123456 }));
  it("rounds the fee to the nearest ngwee and keeps fee + net = gross", () => {
    const s = commissionSplit(12345, 750); // 7.5% of K123.45 = K9.25875
    expect(s).toEqual({ feeCents: 926, netCents: 11419 });
    expect(s.feeCents + s.netCents).toBe(12345);
  });
});

describe("ordersCsv", () => {
  it("writes Lusaka time, Kwacha amounts and escapes awkward text", () => {
    const csv = ordersCsv([{ orderNumber: "PZ-1", createdAt: "2026-12-09T21:30:00Z", productName: 'Chitenge, 6 yards "blue"', quantity: 2, unitPriceCents: 15000, lineTotalCents: 30000, itemStatus: "packed", orderStatus: "processing" }]);
    const [header, line] = csv.trimEnd().split("\r\n");
    expect(header).toBe("Order number,Date (Lusaka),Product,Quantity,Unit price (ZMW),Line total (ZMW),Item status,Order status");
    expect(line).toBe('PZ-1,2026-12-09 23:30,"Chitenge, 6 yards ""blue""",2,150.00,300.00,packed,processing');
  });
  it("neutralises cells that a spreadsheet would run as a formula", () => {
    const csv = ordersCsv([{ orderNumber: "PZ-2", createdAt: "2026-12-09T08:00:00Z", productName: "=HYPERLINK(\"x\")", quantity: 1, unitPriceCents: 100, lineTotalCents: 100, itemStatus: "pending", orderStatus: "processing" }]);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
  });
});
