import { COD_EXPLAINER, COD_SHORT, MOBILE_MONEY_NOTE, SHIPPING_FEE_K } from "../../shared/payments.js";
import { normalizeZambianPhone } from "../lib/phone.js";
import { getAi, type AiProvider } from "../lib/ai.js";

export type Cart = { productId: number; name: string; price: string; qty: number }[];
export interface Session {
  phone: string;
  state: "idle" | "menu" | "category" | "products" | "address" | "contact" | "confirm";
  /** Set for one turn when a person at Peza should follow up. Not stored. */
  needsHuman?: boolean;
  context: { optedOut?: boolean; cart?: Cart; categories?: { slug: string; name: string }[]; listing?: number[]; address?: string; contactPhone?: string };
}
export interface ProductLite { id: number; name: string; price: string; stock: number; image?: string | null }
export interface JobLite { id: number; slug: string; title: string; organisation: string; town: string | null; deadline: string | null }
export interface OrderLite { orderNumber: string; status: string; total: string; createdAt: Date }

/** A reply with tappable buttons or a list. `text` is what providers without them (or a failed send) get. */
export interface RichReply {
  text: string;
  body: string;
  image?: string;
  buttons?: { id: string; title: string }[];
  list?: { button: string; rows: { id: string; title: string; description?: string }[] };
  /** Photo cards sent ahead of this reply. Best effort: `text` already covers what they show. */
  cards?: RichReply[];
}
export type Reply = string | RichReply;
export const replyText = (r: Reply): string => (typeof r === "string" ? r : r.text);

export interface PriceLite { item: string; price: string }

/** Everything the bot needs from the outside world. Real impl: server/bot/store.ts. Tests use a fake. */
export interface BotStore {
  listCategories(): Promise<{ slug: string; name: string }[]>;
  listProducts(categorySlug: string): Promise<ProductLite[]>;
  marketPrices(): Promise<PriceLite[]>;
  openJobs(): Promise<JobLite[]>;
  searchProducts(term: string): Promise<ProductLite[]>;
  getProducts(ids: number[]): Promise<ProductLite[]>;
  recentOrders(phone: string): Promise<OrderLite[]>;
  placeOrder(args: { phone: string; cart: Cart; address: string; contactPhone: string }): Promise<{ orderNumber: string; total: string }>;
}

const k = (n: string | number) => `K${Number(n).toLocaleString("en-ZM", { maximumFractionDigits: 2 })}`;
const LINE = "─────────────";
const FOOTER = "\n\nReply *MENU* for the main menu.";
const MAX_LIST = 8;

export const MENU_TEXT = `*Peza* 🇿🇲 — shop on WhatsApp\n${LINE}\n1. 🛒 Shop\n2. 🧺 My cart\n3. 📦 Track my orders\n4. ❓ Help\n${LINE}\nReply with a number, or type what you want (e.g. *rice*).\nAlso: *AGRI*, *JOBS*, *SELL*, *PRICES*.\n\n${COD_SHORT}: ${COD_EXPLAINER}\n${MOBILE_MONEY_NOTE}`;

export const STATUS_LABEL: Record<string, string> = {
  pending: "⏳ Waiting for confirmation", processing: "✅ Confirmed, being prepared", paid: "✅ Confirmed",
  shipped: "🚚 On the way", delivered: "📦 Delivered", cancelled: "❌ Cancelled",
};

const GREETINGS = new Set(["hi", "hello", "hey", "start", "home", "mwabonwa", "bwanji", "muli bwanji", "mulishani", "hie"]);
/** Opening words that make a message a greeting, even with more after them ("Hello Chisomo"). */
const GREETING_START = /^(?:(?:muli ?bwanji|mulishani|mwabonwa|bwanji|good (?:morning|afternoon|evening|day)|hello|hallo|helo|hie|hey|hi)(?![a-z0-9])[\s,.!?-]*)+/;
/** Small talk and lead-ins that are not product words. */
const SMALL_TALK = /(?<![a-z0-9])(?:how are (?:you|u)(?: doing)?|how is it going|hope (?:you are|you're) (?:well|fine|ok|okay)|i hope you(?: are|'re)? (?:well|fine)|good (?:morning|afternoon|evening|day)|chisomo|peza(?: africa)?|sir|madam|boss|there|team|guys|my friend|please|pls|do you have|do you sell|have you got|i want|i need|i am looking for|i'm looking for|looking for)(?![a-z0-9])/g;

/** null when the message is not a greeting; otherwise what is left to search for ("" for a plain hello). */
export function afterGreeting(msg: string): string | null {
  const start = GREETING_START.exec(msg);
  if (!start) return null;
  const rest = msg.slice(start[0].length).replace(SMALL_TALK, " ");
  return rest.replace(/[^\p{L}\p{N}' -]+/gu, " ").replace(/\s+/g, " ").trim();
}

const GREETING_NOT_FOUND = `Muli bwanji? 👋 Welcome to Peza.\n\nType the name of the item you want (e.g. *rice*), or reply *1* to browse categories.${FOOTER}`;

const ACKS = new Set(["ok", "okay", "thanks", "thank you", "thank u", "zikomo", "natotela"]);

export const WELCOME_IMAGE = "https://shop.peza.africa/images/wa-welcome.jpg";
export const WELCOME: RichReply = {
  text: MENU_TEXT,
  body: "Muli bwanji? Welcome to Peza.",
  image: WELCOME_IMAGE,
  buttons: [{ id: "shop", title: "🛍️ Shop" }, { id: "prices", title: "📈 Market prices" }, { id: "menu", title: "☰ Menu" }],
};
export const MENU_LIST: RichReply = {
  text: MENU_TEXT,
  body: `What would you like to do?\n\n${COD_SHORT}: ${COD_EXPLAINER}`,
  list: {
    button: "Open menu",
    rows: [
      { id: "shop", title: "🛍️ Shop", description: "Phones, groceries, books and more" },
      { id: "agri", title: "🌽 AgriMarket", description: "Farm produce and livestock" },
      { id: "jobs", title: "💼 Jobs", description: "Open jobs on Peza" },
      { id: "sell", title: "🏪 Sell on Peza", description: "Open your own shop" },
      { id: "prices", title: "📈 Market prices", description: "Latest prices for common goods" },
      { id: "cart", title: "🧺 My cart", description: "Review and check out" },
      { id: "track", title: "📦 Track my orders", description: "Where is my order?" },
      { id: "help", title: "❓ Help", description: "Payment and commands" },
    ],
  },
};

/** Categories shown first in the tappable list (WhatsApp allows 10 rows). The rest sit behind "More". */
const FEATURED = ["phones-tablets", "books", "beauty", "home", "baby-kids", "groceries", "agro", "electronics", "fashion"];

export function emptySession(phone: string): Session {
  return { phone, state: "idle", context: {} };
}

function cartTotal(cart: Cart): number { return cart.reduce((s, i) => s + Number(i.price) * i.qty, 0); }

function renderCart(cart: Cart): string {
  if (!cart.length) return `Your cart is empty 🧺\n\nReply *1* to start shopping.${FOOTER}`;
  const lines = cart.map((i) => `• ${i.name} ×${i.qty} = ${k(Number(i.price) * i.qty)}`).join("\n");
  const sub = cartTotal(cart);
  return `🧺 *Your cart*\n${LINE}\n${lines}\n${LINE}\nItems: ${k(sub)}\nDelivery: ${k(SHIPPING_FEE_K)}\n*Total: ${k(sub + SHIPPING_FEE_K)}*\n\nReply *CHECKOUT* to order, *CLEAR* to empty, or keep shopping.`;
}

function renderListing(title: string, products: ProductLite[]): string {
  const lines = products.map((p, i) => `${i + 1}. *${p.name}* — ${k(p.price)}${p.stock <= 0 ? " (sold out)" : ""}`).join("\n");
  return `${title}\n${LINE}\n${lines}\n${LINE}\nReply with a number to add it to your cart.\nReply *CART* to review or *CHECKOUT* to order.${FOOTER}`;
}

const SITE = "https://shop.peza.africa";
const MAX_CARDS = 4;
/** WhatsApp image headers take JPEG or PNG only. */
const photo = (url?: string | null) => (url && /^https:\/\/[^?]+\.(jpe?g|png)(\?.*)?$/i.test(url) ? url : undefined);

function productReply(title: string, products: ProductLite[]): RichReply {
  const cards = products.filter((p) => photo(p.image)).slice(0, MAX_CARDS).map((p): RichReply => {
    const body = `*${p.name}*\n${k(p.price)}`;
    return { text: body, body, image: photo(p.image), buttons: [{ id: `add:${p.id}`, title: "Add to cart" }] };
  });
  return {
    cards,
    text: renderListing(title, products),
    body: `${title}\nTap an item to add it to your cart.`,
    list: {
      button: "See all items",
      rows: [
        ...products.map((p) => ({ id: `add:${p.id}`, title: clip(p.name, 24), description: clip(`${k(p.price)} · ${p.name}`, 72) })),
        { id: "cart", title: "🧺 View cart" },
        { id: "shop", title: "🛍️ More categories" },
      ],
    },
  };
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function showCategories(s: Session, store: BotStore): Promise<Reply> {
  const all = await store.listCategories();
  if (!all.length) return `The shop is being stocked. Please check back soon.${FOOTER}`;
  const rank = (slug: string) => { const i = FEATURED.indexOf(slug); return i < 0 ? FEATURED.length : i; };
  const cats = [...all].sort((a, b) => rank(a.slug) - rank(b.slug));
  s.state = "category";
  s.context.categories = cats;
  const lines = cats.map((c, i) => `${i + 1}. ${c.name}`).join("\n");
  const rows = cats.map((c, i) => ({ id: String(i + 1), title: clip(c.name, 24) }));
  return {
    text: `🛒 *Shop by category*\n${LINE}\n${lines}\n${LINE}\nReply with a number, or type what you are looking for (e.g. *rice*).${FOOTER}`,
    body: "Pick a category, or type what you are looking for (e.g. *rice*).",
    list: { button: "Shop by category", rows: rows.length > 10 ? [...rows.slice(0, 9), { id: "more", title: "More categories" }] : rows },
  };
}

async function showPrices(store: BotStore): Promise<Reply> {
  const prices = await store.marketPrices();
  if (!prices.length) return `No market prices yet. Please check back soon.${FOOTER}`;
  const lines = prices.slice(0, 12).map((p) => `• ${p.item}: *${p.price}*`).join("\n");
  const text = `📈 *Market prices*\n${LINE}\n${lines}${FOOTER}`;
  return { text, body: `📈 *Market prices*\n${lines}`, buttons: [{ id: "shop", title: "🛍️ Shop" }, { id: "menu", title: "☰ Menu" }] };
}

export const SEARCH_TERMS_SYSTEM = `You turn a WhatsApp message from a shopper in Zambia into product search words for a shop catalogue.
Reply with 1 to 3 short search terms, one per line, most likely first. Each term is 1 to 3 words, in English, naming a product (e.g. "mealie meal", "phone charger", "school shoes").
Translate Bemba, Nyanja, Tonga or Lozi words into the English product name. Use common Zambian product names.
If the message is not about buying a product, reply with exactly: NONE
No numbers, prices, punctuation or explanations.`;

/** AI's search terms for a message, cleaned. [] when AI is off, fails, or says it isn't a product. */
export async function suggestSearchTerms(ai: AiProvider, message: string): Promise<string[]> {
  if (!ai.isConfigured()) return [];
  const out = await ai.generate(SEARCH_TERMS_SYSTEM, message.slice(0, 300), { maxTokens: 40 });
  if (!out || /^\s*none\b/i.test(out)) return [];
  const seen = new Set([message.trim().toLowerCase()]);
  return out.split(/\r?\n|,/)
    .map((t) => t.toLowerCase().replace(/^[\s*•\-\d.)]+/, "").replace(/[^a-z0-9 '-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40))
    .filter((t) => t.length >= 2 && !seen.has(t) && (seen.add(t), true))
    .slice(0, 3);
}

async function showSearch(s: Session, store: BotStore, term: string, ai: AiProvider, notFound?: string): Promise<Reply> {
  const inStock = async (t: string) => (await store.searchProducts(t)).filter((p) => p.stock > 0).slice(0, MAX_LIST);
  let found = await inStock(term);
  let title = `🔎 *Results for "${term}"*`;
  if (!found.length) {
    // AI only picks search words; every product, price and sentence still comes from the catalogue and templates.
    for (const t of await suggestSearchTerms(ai, term)) {
      found = await inStock(t);
      if (found.length) { title = `🔎 *I searched for "${t}"*`; break; }
    }
  }
  if (!found.length) s.needsHuman = true;
  if (!found.length) return notFound ?? `I could not find "${term}" 😔\n\nTry another word, or reply *1* to browse categories.${FOOTER}`;
  s.state = "products";
  s.context.listing = found.map((p) => p.id);
  return productReply(title, found);
}

async function showTrack(s: Session, store: BotStore): Promise<string> {
  const orders = await store.recentOrders(s.phone);
  if (!orders.length) return `You have no orders yet 📦\n\nReply *1* to start shopping.${FOOTER}`;
  const lines = orders.slice(0, 3).map((o) => `#${o.orderNumber}\n   ${STATUS_LABEL[o.status] ?? o.status} — ${k(o.total)}`).join("\n\n");
  return `📦 *Your recent orders*\n${LINE}\n${lines}${FOOTER}`;
}

async function showAgri(s: Session, store: BotStore): Promise<Reply> {
  const items = (await store.listProducts("agro")).filter((p) => p.stock > 0).slice(0, MAX_LIST);
  if (!items.length) return `No farm produce listed yet 😔${FOOTER}`;
  s.state = "products";
  s.context.listing = items.map((p) => p.id);
  return productReply("🌽 *AgriMarket*", items);
}

async function showJobs(store: BotStore): Promise<Reply> {
  const jobs = (await store.openJobs()).slice(0, 9);
  if (!jobs.length) return `No open jobs right now. Please check back soon.${FOOTER}`;
  const where = (j: JobLite) => [j.organisation, j.town].filter(Boolean).join(" · ");
  const lines = jobs.map((j) => `• *${j.title}* — ${where(j)}\n  ${SITE}/opportunities/o/${j.slug}`).join("\n");
  return {
    text: `💼 *Open jobs*\n${LINE}\n${lines}${FOOTER}`,
    body: `💼 *Open jobs*\nPick one to see how to apply. All jobs: ${SITE}/opportunities/jobs`,
    list: { button: "See jobs", rows: jobs.map((j) => ({ id: `job:${j.id}`, title: clip(j.title, 24), description: clip(`${j.title} · ${where(j)}`, 72) })) },
  };
}

async function showJob(store: BotStore, id: number): Promise<Reply> {
  const job = (await store.openJobs()).find((j) => j.id === id);
  if (!job) return `That job has closed. Reply *JOBS* to see what is open.`;
  const details = [job.organisation, job.town, job.deadline ? `Closes ${job.deadline}` : null].filter(Boolean).join("\n");
  return `💼 *${job.title}*\n${details}\n\nRead more and apply:\n${SITE}/opportunities/o/${job.slug}${FOOTER}`;
}

const SELL_TEXT = `🏪 *Sell on Peza*\n\nOpen your seller account, then list your products. We review each seller before the shop goes live.\n\n${SITE}/vendor`;

async function addToCart(s: Session, store: BotStore, id: number | undefined): Promise<Reply> {
  if (!id) return `Please reply with a number from the list.${FOOTER}`;
  const [product] = await store.getProducts([id]);
  if (!product || product.stock <= 0) return `Sorry, that item is sold out. Pick another number.${FOOTER}`;
  const cart = s.context.cart ?? [];
  const existing = cart.find((c) => c.productId === id);
  if (existing) {
    if (existing.qty + 1 > product.stock) return `Only ${product.stock} of *${product.name}* left. Pick another item or reply *CART*.${FOOTER}`;
    existing.qty += 1;
  } else {
    cart.push({ productId: id, name: product.name, price: product.price, qty: 1 });
  }
  s.context.cart = cart;
  const sub = cartTotal(cart);
  const text = `✅ *${product.name}* added.\n\nCart: ${cart.reduce((n, i) => n + i.qty, 0)} item(s), ${k(sub)} before delivery.\n\nPick another number to add more, or reply *CHECKOUT* to order, *CART* to review.`;
  return {
    text,
    body: `✅ *${product.name}* added.\nCart: ${cart.reduce((n, i) => n + i.qty, 0)} item(s), ${k(sub)} before delivery.`,
    buttons: [{ id: "checkout", title: "Checkout" }, { id: "cart", title: "🧺 View cart" }, { id: "shop", title: "🛍️ Keep shopping" }],
  };
}

/** Refresh prices from the database so the summary matches what the server will charge. */
async function repriced(cart: Cart, store: BotStore): Promise<{ cart: Cart; problem?: string }> {
  const fresh = await store.getProducts(cart.map((c) => c.productId));
  const byId = new Map(fresh.map((p) => [p.id, p]));
  const out: Cart = [];
  for (const item of cart) {
    const p = byId.get(item.productId);
    if (!p || p.stock <= 0) return { cart, problem: `*${item.name}* is no longer available. Reply *CART* to review your cart.` };
    if (item.qty > p.stock) return { cart, problem: `Only ${p.stock} of *${p.name}* left. Reply *CART* to review your cart.` };
    out.push({ ...item, name: p.name, price: p.price });
  }
  return { cart: out };
}

// ── Buyer questions the catalogue search cannot answer ──
/** The shop's product button sends "I'm interested in ... Ref: PZ-<product id>-<code>". */
const SHOP_REF = /\bref:\s*pz-(\d{1,9})-[a-z0-9]+/i;
/** Another business's away message. Replying to it starts a bot-to-bot loop. */
const AUTO_REPLY = /^(?:thank you for (?:contacting|reaching|your message)|thanks for (?:contacting|messaging)|hi\b.{0,6}welcome to)/i;
export const isAutoReply = (text: string): boolean => AUTO_REPLY.test(text.trim()) && !/peza/i.test(text.slice(0, 60));

const PAY_QUESTION = /\b(?:pay(?:ment|ing)?|deposit|cash on delivery|cod)\b/;
const DELIVERY_QUESTION = /\b(?:deliver(?:y|ed|ing)?|do you send|send to|transport)\b/;
const PICKUP_QUESTION = /\b(?:collect(?:ion|ing)?|pick(?:ing)?[ -]?(?:it )?up|come (?:and )?(?:see|get))\b/;
const HUMAN_QUESTION = /\b(?:where are you|your (?:address|location)|located|branch|photos?|pictures?|pics|call me|speak to|talk to|human|agent)\b/;

export const PAYMENT_ANSWER = `💵 *How payment works*\nIn Lusaka, items we have in hand are paid when they arrive, after you have seen them.\nFor some items you can collect and pay at a shop we direct you to.\nFor special orders and places outside Lusaka, a person from Peza confirms the delivery cost and payment terms first.\n\nPlease do not send money until Peza has confirmed your order. We never ask for your PIN.`;
const DELIVERY_ANSWER = `🚚 *Delivery*\nTell us your town and area and the item you want. A person from Peza will confirm the delivery cost and how many days it takes.\nSome items can also be collected from a shop.`;
export const PICKUP_ANSWER = `🏬 *Collect from a shop*\nSome items can be collected and paid for at a shop we direct you to. Tell us the item you want. A person from Peza will confirm if it can be collected, which shop, and that it is there.\n\nPlease wait for that confirmation before you travel.`;
const HANDOFF_ANSWER = `🙋 I have passed this to a person at Peza. They will reply here.\n\nReply *MENU* to keep browsing.`;

async function showShopItem(s: Session, store: BotStore, id: number): Promise<Reply> {
  const [p] = await store.getProducts([id]);
  if (!p || p.stock <= 0) { s.needsHuman = true; return `That item is not available right now. A person from Peza will check for you.${FOOTER}`; }
  s.needsHuman = true;
  s.state = "products";
  s.context.listing = [p.id];
  const body = `Yes, *${p.name}* is listed at *${k(p.price)}*. A person from Peza will confirm it is in stock.\n\nWhich town and area are you in?`;
  return { text: `${body}\n\nReply *1* to add it to your cart.`, body, image: photo(p.image), buttons: [{ id: `add:${p.id}`, title: "Add to cart" }] };
}

/**
 * One inbound text -> one reply. Mutates the session in place; the caller persists it.
 * No free-form payment promises: every payment sentence comes from shared/payments. AI (optional,
 * GEMINI_API_KEY) only turns an unmatched message into search words; without it the bot works the same.
 */
export async function handleMessage(s: Session, rawText: string, store: BotStore, ai: AiProvider = getAi()): Promise<Reply> {
  const input = rawText.trim();
  const msg = input.toLowerCase();
  s.context ||= {};

  if (!input) { s.needsHuman = true; return `I can read text messages. A person from Peza will look at what you sent. Reply *MENU* to browse meanwhile.`; }

  const ref = SHOP_REF.exec(input);
  if (ref && !["address", "contact", "confirm"].includes(s.state)) return showShopItem(s, store, Number(ref[1]));
  if (msg === "stop" || msg === "unsubscribe") {
    s.context.optedOut = true; s.state = "idle";
    return `You will not get offers from Peza. You can still message us any time.`;
  }

  // ── global commands (work in every state) ──
  if (GREETINGS.has(msg)) { s.state = "menu"; return WELCOME; }
  if (msg === "menu" || msg === "0" || msg === "back") { s.state = "menu"; return MENU_LIST; }
  if (msg === "shop") return showCategories(s, store);
  if (msg === "prices" || msg === "market prices") { s.state = "menu"; return showPrices(store); }
  if (msg === "agri" || msg === "agrimarket") return showAgri(s, store);
  if (msg === "jobs") { s.state = "menu"; return showJobs(store); }
  if (msg === "sell" || msg === "sell on peza") { s.state = "menu"; return SELL_TEXT; }
  const tap = /^(add|job):(\d+)$/.exec(msg);
  if (tap?.[1] === "job") return showJob(store, Number(tap[2]));
  if (tap) { s.state = "products"; return addToCart(s, store, Number(tap[2])); }
  // "OK" mid-checkout is an answer, not small talk.
  if (ACKS.has(msg) && !["address", "contact", "confirm"].includes(s.state)) return `You're welcome 🙂${FOOTER}`;
  if (msg === "more" && s.context.categories) { s.state = "category"; return `${s.context.categories.map((c, i) => `${i + 1}. ${c.name}`).join("\n")}\n\nReply with a number.`; }
  if (msg === "cart" || msg === "2" && s.state === "menu") { return renderCart(s.context.cart ?? []); }
  if (msg === "clear") { s.context.cart = []; return `🗑 Cart cleared.\n\nReply *1* to shop.${FOOTER}`; }
  if (msg === "track" || msg === "orders" || (msg === "3" && s.state === "menu")) return showTrack(s, store);
  if (msg === "help" || (msg === "4" && s.state === "menu")) {
    return `*Peza help* 🆘\n${LINE}\n• *MENU* — main menu\n• *CART* — your cart\n• *CHECKOUT* — place an order\n• *TRACK* — your orders\n${LINE}\n${COD_SHORT}: ${COD_EXPLAINER}\n${MOBILE_MONEY_NOTE}\n\nWeb shop: shop.peza.africa`;
  }
  if (msg === "checkout") {
    if (!s.context.cart?.length) return `Your cart is empty 🧺\n\nReply *1* to start shopping.${FOOTER}`;
    const check = await repriced(s.context.cart, store);
    if (check.problem) return check.problem;
    s.context.cart = check.cart;
    s.state = "address";
    return `🏠 *Delivery address*\n\nWhere should we deliver?\nExample: *Plot 45, Kabulonga, near Shoprite*\n\nType your address 👇\n(Reply *0* to cancel)`;
  }

  if (!["address", "contact", "confirm"].includes(s.state)) {
    const answer = PICKUP_QUESTION.test(msg) ? PICKUP_ANSWER : PAY_QUESTION.test(msg) ? PAYMENT_ANSWER : DELIVERY_QUESTION.test(msg) ? DELIVERY_ANSWER : HUMAN_QUESTION.test(msg) ? HANDOFF_ANSWER : undefined;
    if (answer) { s.needsHuman = true; return answer; }
  }

  // A greeting with more after it. Checkout answers (address, number, confirm) are left alone.
  if (!["address", "contact", "confirm"].includes(s.state)) {
    const rest = afterGreeting(msg);
    if (rest === "") { s.state = "menu"; return WELCOME; }
    if (rest) { s.state = "menu"; return showSearch(s, store, rest, ai, GREETING_NOT_FOUND); }
  }

  // ── state handlers ──
  switch (s.state) {
    case "address": {
      if (input.length < 5 || /^\d+$/.test(input)) return `⚠️ Please type a full delivery address (area, street or landmark).\n\nExample: *Plot 45, Kabulonga, near Shoprite*`;
      s.context.address = input.slice(0, 300);
      s.state = "contact";
      const sender = normalizeZambianPhone(s.phone);
      return `📞 *Contact number*\n\nWhich number should the rider call?\nReply *YES* to use ${sender ?? s.phone}, or type another number.`;
    }
    case "contact": {
      const chosen = msg === "yes" || msg === "y" ? normalizeZambianPhone(s.phone) : normalizeZambianPhone(input);
      if (!chosen) return `⚠️ That number does not look right.\n\nExample: *0977 123 456*\nOr reply *YES* to use your WhatsApp number.`;
      s.context.contactPhone = chosen;
      const check = await repriced(s.context.cart ?? [], store);
      if (check.problem) { s.state = "menu"; return check.problem; }
      s.context.cart = check.cart;
      s.state = "confirm";
      const sub = cartTotal(check.cart);
      const lines = check.cart.map((i) => `• ${i.name} ×${i.qty} = ${k(Number(i.price) * i.qty)}`).join("\n");
      return `📋 *Order summary*\n${LINE}\n${lines}\n${LINE}\nItems: ${k(sub)}\nDelivery: ${k(SHIPPING_FEE_K)}\n*Total: ${k(sub + SHIPPING_FEE_K)}*\n\n📍 ${s.context.address}\n📞 ${chosen}\n\n💵 ${COD_SHORT}. ${COD_EXPLAINER}\n${MOBILE_MONEY_NOTE}\n\nReply *CONFIRM* to place your order, or *0* to cancel.`;
    }
    case "confirm": {
      if (msg !== "confirm" && msg !== "yes") return `Reply *CONFIRM* to place your order, or *0* to cancel.`;
      const { cart, address, contactPhone } = s.context;
      if (!cart?.length || !address || !contactPhone) { s.state = "menu"; return `Something went missing. Let's start again.\n\n${MENU_TEXT}`; }
      try {
        const placed = await store.placeOrder({ phone: s.phone, cart, address, contactPhone });
        s.context = s.context.optedOut ? { optedOut: true } : {};
        s.state = "menu";
        return `🎉 *Order placed!*\n${LINE}\nOrder: *#${placed.orderNumber}*\nTotal: *${k(placed.total)}*\n${LINE}\n💵 ${COD_SHORT}. ${COD_EXPLAINER}\nThe seller has been notified and will contact you.\n\nReply *TRACK* to follow your order, or *MENU*.`;
      } catch (e) {
        s.state = "confirm";
        const detail = e instanceof Error ? e.message : "";
        return `Sorry, we could not place that order. ${detail ? detail + "\n\n" : ""}Reply *CONFIRM* to try again, or *CART* to change your items.`;
      }
    }
    case "category": {
      const n = Number(msg);
      if (Number.isInteger(n) && n >= 1 && s.context.categories?.[n - 1]) {
        const cat = s.context.categories[n - 1];
        const items = (await store.listProducts(cat.slug)).filter((p) => p.stock > 0).slice(0, MAX_LIST);
        if (!items.length) return `No items in *${cat.name}* yet 😔\n\nPick another category.${FOOTER}`;
        s.state = "products";
        s.context.listing = items.map((p) => p.id);
        return productReply(`*${cat.name}*`, items);
      }
      if (Number.isInteger(n)) return `Please reply with a number from the list.${FOOTER}`;
      return showSearch(s, store, input, ai);
    }
    case "products": {
      const n = Number(msg);
      if (Number.isInteger(n) && n >= 1) return addToCart(s, store, s.context.listing?.[n - 1]);
      return showSearch(s, store, input, ai);
    }
    default: {
      if (msg === "1") return showCategories(s, store);
      if (/^\d+$/.test(msg)) { s.state = "menu"; return `Please reply with a number from the menu.\n\n${MENU_TEXT}`; }
      return showSearch(s, store, input, ai);
    }
  }
}
