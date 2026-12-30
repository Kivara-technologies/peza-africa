// Plain-English next steps from the visit numbers. Pure, so it can be tested.

export interface SuggestionInput {
  totals: { visitors: number };
  channels: { channel: string; visitors: number }[];
  hours: { hour: number; visitors: number }[];
  products: { name: string; views: number; carts: number; whatsapp: number; stock: number }[];
  searches: { term: string; matches: number }[];
}

export function suggestions(d: SuggestionInput): string[] {
  const tips: string[] = [];
  const missing = d.searches.filter((s) => s.matches === 0).slice(0, 3).map((s) => `“${s.term}”`);
  if (missing.length) tips.push(`People searched for ${missing.join(", ")} and found no product with that name. Consider stocking or renaming.`);
  const lowStock = d.products.filter((p) => p.stock <= 5 && p.carts + p.whatsapp > 0).slice(0, 2);
  for (const p of lowStock) tips.push(`Restock ${p.name}: people want it and only ${p.stock} are left.`);
  const ignored = d.products.filter((p) => p.views >= 5 && p.carts + p.whatsapp === 0).slice(0, 2);
  for (const p of ignored) tips.push(`${p.name} was viewed ${p.views} times with no cart or WhatsApp tap. Check its price, photo and description.`);
  const hot = d.products.filter((p) => p.carts + p.whatsapp > 0).sort((a, b) => b.carts + b.whatsapp - (a.carts + a.whatsapp))[0];
  if (hot) tips.push(`Post ${hot.name} on your WhatsApp status. It draws the most interest.`);
  const all = d.channels.reduce((s, c) => s + c.visitors, 0);
  const direct = d.channels.filter((c) => c.channel === "direct").reduce((s, c) => s + c.visitors, 0);
  if (all >= 10 && direct / all > 0.6) tips.push("Most visitors have no known source. Use the share links below so you can see which posts work.");
  const ai = d.channels.filter((c) => c.channel === "ai_search").reduce((s, c) => s + c.visitors, 0);
  if (all >= 10 && ai / all > 0.2) tips.push(`${ai} visitors came from AI assistants such as ChatGPT. Clear product names, prices and descriptions help them recommend you.`);
  const peak = [...d.hours].sort((a, b) => b.visitors - a.visitors)[0];
  if (peak && d.totals.visitors >= 20) tips.push(`Your busiest hour is ${peak.hour}:00. Post just before it.`);
  return tips.slice(0, 6);
}
