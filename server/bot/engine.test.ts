import { describe, it, expect } from "vitest";
import { isAutoReply, PAYMENT_ANSWER, PICKUP_ANSWER, handleMessage as handleRich, replyText, emptySession, suggestSearchTerms, MENU_TEXT, type BotStore, type ProductLite } from "./engine.js";
import type { AiProvider } from "../lib/ai.js";

const handleMessage = async (...a: Parameters<typeof handleRich>) => replyText(await handleRich(...a));

const catalog: Record<string, ProductLite[]> = {
  groceries: [
    { id: 1, name: "Rice 25kg", price: "400.00", stock: 10 },
    { id: 2, name: "Cooking oil 5L", price: "150.50", stock: 0 },
    { id: 3, name: "Sugar 2kg", price: "60.00", stock: 3 },
  ],
};
function fakeStore(overrides: Partial<BotStore> = {}): BotStore & { placed: unknown[] } {
  const placed: unknown[] = [];
  const all = Object.values(catalog).flat();
  return {
    placed,
    listCategories: async () => [{ slug: "groceries", name: "Groceries" }],
    listProducts: async (slug) => catalog[slug] ?? [],
    openJobs: async () => [{ id: 7, slug: "driver-lusaka", title: "Delivery driver wanted in Lusaka", organisation: "Acme", town: "Lusaka", deadline: null }],
    marketPrices: async () => [{ item: "Maize (50kg)", price: "K347.00" }],
    searchProducts: async (t) => all.filter((p) => p.name.toLowerCase().includes(t.toLowerCase())),
    getProducts: async (ids) => all.filter((p) => ids.includes(p.id)),
    recentOrders: async () => [{ orderNumber: "ORD-1", status: "processing", total: "550.00", createdAt: new Date() }],
    placeOrder: async (args) => { placed.push(args); return { orderNumber: "ORD-TEST1", total: "550.00" }; },
    ...overrides,
  };
}
const say = (s: ReturnType<typeof emptySession>, store: BotStore, ...msgs: string[]) =>
  msgs.reduce<Promise<string>>(async (prev, m) => { await prev; return handleMessage(s, m, store); }, Promise.resolve(""));

describe("WhatsApp bot", () => {
  it("greets with the menu and states the payment model", async () => {
    const s = emptySession("+260977123456");
    const reply = await handleMessage(s, "hi", fakeStore());
    expect(reply).toBe(MENU_TEXT);
    expect(reply).toMatch(/Cash on Delivery/);
    expect(reply).toMatch(/Airtel Money and MTN MoMo are coming soon/);
  });

  it("greets back when a hello has more words after it", async () => {
    for (const m of ["Hello Chisomo", "Hi there, how are you?", "Good morning sir", "Muli bwanji boss"]) {
      expect(await handleMessage(emptySession("+260977123456"), m, fakeStore())).toBe(MENU_TEXT);
    }
  });

  it("searches for what follows a greeting, and stays friendly when nothing matches", async () => {
    expect(await handleMessage(emptySession("+260977123456"), "Hello, do you have rice?", fakeStore())).toMatch(/Rice 25kg/);
    const miss = await handleMessage(emptySession("+260977123456"), "Hi, how much is delivery", fakeStore());
    expect(miss).toMatch(/town and area/);
    expect(miss).not.toMatch(/could not find/);
  });

  it("does not treat words that only start like a greeting as one", async () => {
    expect(await handleMessage(emptySession("+260977123456"), "heyday lamp", fakeStore())).toMatch(/could not find "heyday lamp"/);
  });

  it("runs the full COD flow: shop -> add -> checkout -> address -> contact -> confirm", async () => {
    const s = emptySession("+260977123456"); const store = fakeStore();
    await say(s, store, "hi", "1", "1"); // menu, categories, pick Groceries
    expect(s.state).toBe("products");
    const added = await handleMessage(s, "1", store);
    expect(added).toMatch(/Rice 25kg.*added/s);
    expect(await handleMessage(s, "checkout", store)).toMatch(/Delivery address/);
    expect(await handleMessage(s, "Plot 4, Kabulonga, near Shoprite", store)).toMatch(/Contact number/);
    const summary = await handleMessage(s, "yes", store);
    expect(summary).toMatch(/Total: K550/);
    expect(summary).toMatch(/Cash on Delivery/);
    expect(summary).toMatch(/coming soon/i);
    const done = await handleMessage(s, "confirm", store);
    expect(done).toMatch(/Order placed/);
    expect(done).toMatch(/#ORD-TEST1/);
    expect(store.placed).toHaveLength(1);
    expect(store.placed[0]).toMatchObject({ phone: "+260977123456", address: "Plot 4, Kabulonga, near Shoprite", contactPhone: "+260977123456" });
    expect(s.context.cart).toBeUndefined();
  });

  it("never claims automatic collection or asks for a PIN, in any reply of the flow", async () => {
    const s = emptySession("+260977123456"); const store = fakeStore();
    const replies = [
      ...(await Promise.all([])),
    ];
    for (const m of ["hi", "1", "1", "1", "checkout", "Plot 4, Kabulonga", "yes", "confirm", "help", "track"]) replies.push(await handleMessage(s, m, store) as never);
    for (const r of replies as string[]) {
      expect(r).not.toMatch(/\bpin\b/i);
      expect(r).not.toMatch(/collected automatically/i);
      expect(r).not.toMatch(/dial \*115/i);
      expect(r).not.toMatch(/send money|pay via airtel/i);
    }
  });

  it("hides sold-out items and refuses an empty-cart checkout", async () => {
    const s = emptySession("+260977123456"); const store = fakeStore();
    const list = await say(s, store, "hi", "1", "1");
    expect(list).not.toMatch(/Cooking oil/);
    expect(await handleMessage(emptySession("+260970000000"), "checkout", store)).toMatch(/cart is empty/i);
  });

  it("will not add more than the stock available", async () => {
    const s = emptySession("+260977123456"); const store = fakeStore();
    await say(s, store, "hi", "1", "1"); // listing: Rice(10), Sugar(3)
    await say(s, store, "2", "2", "2"); // 3 sugars
    expect(await handleMessage(s, "2", store)).toMatch(/Only 3/);
  });

  it("re-prompts on bad address and bad phone instead of accepting them", async () => {
    const s = emptySession("+260977123456"); const store = fakeStore();
    await say(s, store, "hi", "1", "1", "1", "checkout");
    expect(await handleMessage(s, "1", store)).toMatch(/full delivery address/);
    expect(await handleMessage(s, "ab", store)).toMatch(/full delivery address/);
    await handleMessage(s, "Plot 4, Kabulonga", store);
    expect(await handleMessage(s, "not a number", store)).toMatch(/does not look right/);
    expect(await handleMessage(s, "0966 123 456", store)).toMatch(/Order summary/);
    expect(s.context.contactPhone).toBe("+260966123456");
  });

  it("surfaces an order failure and lets the buyer retry", async () => {
    const s = emptySession("+260977123456");
    const store = fakeStore({ placeOrder: async () => { throw new Error('Only 1 left of "Rice 25kg" — reduce the quantity'); } });
    await say(s, store, "hi", "1", "1", "1", "checkout", "Plot 4, Kabulonga", "yes");
    const reply = await handleMessage(s, "confirm", store);
    expect(reply).toMatch(/could not place that order/);
    expect(s.state).toBe("confirm");
  });

  it("finds products by typing a word, and tracks orders", async () => {
    const s = emptySession("+260977123456"); const store = fakeStore();
    expect(await handleMessage(s, "rice", store)).toMatch(/Results for "rice"/);
    expect(await handleMessage(s, "track", store)).toMatch(/#ORD-1.*Confirmed/s);
  });

  it("handles empty and non-text input without crashing", async () => {
    expect(await handleMessage(emptySession("+260977123456"), "", fakeStore())).toMatch(/text messages/);
  });
});

describe("AI search fallback", () => {
  const fakeAi = (reply: string | null, configured = true): AiProvider & { calls: string[] } => {
    const calls: string[] = [];
    return { name: "fake", calls, isConfigured: () => configured, generate: async (_sys, user) => { calls.push(user); return reply; } };
  };

  it("does not call AI when the plain search finds something", async () => {
    const ai = fakeAi("rice");
    const reply = await handleMessage(emptySession("+260977123456"), "rice", fakeStore(), ai);
    expect(reply).toMatch(/Results for "rice"/);
    expect(ai.calls).toHaveLength(0);
  });

  it("searches the AI's words when the shopper's words find nothing", async () => {
    const s = emptySession("+260977123456");
    const ai = fakeAi("Shuga\nsugar\nbrown sugar");
    const reply = await handleMessage(s, "nifuna shuga ya tiyi", fakeStore(), ai);
    expect(reply).toMatch(/I searched for "sugar"/);
    expect(reply).toMatch(/Sugar 2kg/);
    expect(s.state).toBe("products");
    expect(await handleMessage(s, "1", fakeStore(), ai)).toMatch(/Sugar 2kg\* added/);
  });

  it("never lists sold-out items found through AI", async () => {
    const reply = await handleMessage(emptySession("+260977123456"), "mafuta", fakeStore(), fakeAi("cooking oil"));
    expect(reply).toMatch(/could not find "mafuta"/);
  });

  it("keeps the normal not-found reply when AI is off, fails, or says NONE", async () => {
    for (const ai of [fakeAi("sugar", false), fakeAi(null), fakeAi("NONE")]) {
      const reply = await handleMessage(emptySession("+260977123456"), "what time do you close", fakeStore(), ai);
      expect(reply).toMatch(/could not find "what time do you close"/);
    }
  });

  it("cleans AI output into at most 3 short terms", async () => {
    expect(await suggestSearchTerms(fakeAi("1. Phone charger!\n- K50 cable, usb cable\nearphones\nextra"), "chaja")).toEqual(["phone charger", "k50 cable", "usb cable"]);
  });
});

describe("tappable replies", () => {
  it("welcomes with banner and three buttons, and Menu opens a list", async () => {
    const s = emptySession("+260977123456");
    const hi = await handleRich(s, "Hi", fakeStore());
    expect(hi).toMatchObject({ body: "Muli bwanji? Welcome to Peza." });
    expect(typeof hi !== "string" && hi.buttons?.map((b) => b.id)).toEqual(["shop", "prices", "menu"]);
    const menu = await handleRich(s, "menu", fakeStore());
    expect(typeof menu !== "string" && menu.list?.rows.length).toBe(8);
  });

  it("shows prices, and does not search for OK", async () => {
    const s = emptySession("+260977123456");
    expect(await handleMessage(s, "prices", fakeStore())).toMatch(/Maize \(50kg\).*K347/);
    expect(await handleMessage(s, "OK", fakeStore())).toMatch(/welcome/i);
  });

  it("keeps list titles within WhatsApp limits and puts extra categories behind More", async () => {
    const cats = Array.from({ length: 15 }, (_, i) => ({ slug: `c${i}`, name: `A very long category name number ${i}` }));
    const s = emptySession("+260977123456");
    const reply = await handleRich(s, "shop", fakeStore({ listCategories: async () => cats }));
    const rows = typeof reply !== "string" ? reply.list!.rows : [];
    expect(rows).toHaveLength(10);
    expect(rows.every((r) => r.title.length <= 24)).toBe(true);
    expect(await handleMessage(s, "more", fakeStore())).toMatch(/15\./);
  });
});

describe("photo cards, jobs, selling and AgriMarket", () => {
  const items = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, name: `Item ${i + 1}`, price: "10.00", stock: 5, image: i === 0 ? "https://x.test/a.webp" : "https://x.test/a.jpg" }));
  const store = () => fakeStore({ listProducts: async () => items, getProducts: async (ids) => items.filter((p) => ids.includes(p.id)) });

  it("sends up to 4 JPEG/PNG cards and a list within 10 rows", async () => {
    const reply = await handleRich(emptySession("+260977123456"), "agri", store());
    if (typeof reply === "string") throw new Error("expected a rich reply");
    expect(reply.cards).toHaveLength(4);
    expect(reply.cards![0].buttons![0].id).toBe("add:2");
    expect(reply.list!.rows).toHaveLength(10);
  });

  it("adds a tapped card to the cart", async () => {
    const s = emptySession("+260977123456");
    expect(await handleMessage(s, "add:3", store())).toMatch(/Item 3.*added/s);
    expect(s.context.cart).toMatchObject([{ productId: 3, qty: 1 }]);
  });

  it("lists jobs with links and opens one", async () => {
    const s = emptySession("+260977123456");
    expect(await handleMessage(s, "jobs", fakeStore())).toMatch(/opportunities\/o\/driver-lusaka/);
    expect(await handleMessage(s, "job:7", fakeStore())).toMatch(/apply/i);
    expect(await handleMessage(s, "sell", fakeStore())).toMatch(/shop\.peza\.africa\/vendor/);
  });
});

describe("buyer questions", () => {
  const s = () => emptySession("+260977123456");

  it("answers the shop button message with that product", async () => {
    const session = s();
    const reply = await handleMessage(session, `Hi! I'm interested in "Rice 25kg" on PEZA. Is it still available?\n\nRef: PZ-1-ABC123`, fakeStore());
    expect(reply).toMatch(/Rice 25kg.*K400/);
    expect(reply).toMatch(/town and area/);
    expect(session.needsHuman).toBe(true);
    expect(await handleMessage(session, "1", fakeStore())).toMatch(/added/);
  });

  it("answers payment questions without asking for money", async () => {
    for (const m of ["Now what about payment", "Paying process", "How am I supposed to pay after delivery or before", "Do you deliver before payment or not"]) {
      expect(await handleMessage(s(), m, fakeStore())).toBe(PAYMENT_ANSWER);
    }
  });

  it("answers delivery questions and hands photo and location requests to a person", async () => {
    expect(await handleMessage(s(), "Do you send to Kitwe?", fakeStore())).toMatch(/town and area/);
    const session = s();
    expect(await handleMessage(session, "Waiting for the photos", fakeStore())).toMatch(/person at Peza/);
    expect(session.needsHuman).toBe(true);
  });

  it("offers collection for some items only, and asks the buyer to wait for confirmation", async () => {
    for (const m of ["Can I collect it myself?", "I will pick it up", "Can I come and see it"]) {
      const session = s();
      expect(await handleMessage(session, m, fakeStore())).toBe(PICKUP_ANSWER);
      expect(session.needsHuman).toBe(true);
    }
  });

  it("flags a failed search for a person, but not a successful one", async () => {
    const miss = s(); await handleMessage(miss, "leather belt", fakeStore()); expect(miss.needsHuman).toBe(true);
    const hit = s(); await handleMessage(hit, "rice", fakeStore()); expect(hit.needsHuman).toBeUndefined();
  });

  it("records STOP", async () => {
    const session = s();
    expect(await handleMessage(session, "STOP", fakeStore())).toMatch(/will not get offers/);
    expect(session.context.optedOut).toBe(true);
  });

  it("recognises other businesses' away messages, not buyers", () => {
    expect(isAutoReply("Thank you for contacting BYMART! How we can help you?")).toBe(true);
    expect(isAutoReply("Thank you appreciated")).toBe(false);
    expect(isAutoReply("Hi PEZA!")).toBe(false);
  });
});
