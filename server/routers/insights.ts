import { z } from "zod";
import { sql } from "drizzle-orm";
import { router, adminProcedure } from "../trpc.js";
import { one, rows } from "../lib/sql.js";

// Shop traffic for the admin console, read from the first-party visit log (attribution_*).
// Everything is one statement so a slow serverless connection pays for one round trip only.

export interface Totals { visitors: number; visits: number; productViews: number; whatsapp: number; carts: number; checkouts: number; orders: number }
export interface ProductInterest { id: number; name: string; image: string | null; price: number; stock: number; views: number; viewers: number; carts: number; whatsapp: number; sold: number }
export interface InsightsReport {
  totals: Totals;
  previous: Totals;
  /** Visits left out because they look like crawlers: desktop, no referrer, one page, no clicks. */
  automated: number;
  live: number;
  returning: number;
  funnel: { visitors: number; viewedProduct: number; interested: number; checkout: number; ordered: number };
  series: { day: string; visitors: number; productViews: number; actions: number }[];
  channels: { channel: string; source: string | null; visitors: number; interested: number }[];
  campaigns: { campaign: string; source: string | null; visitors: number; productViews: number; interested: number }[];
  devices: { device: string; visitors: number }[];
  hours: { hour: number; visitors: number }[];
  landings: { path: string; visitors: number }[];
  categories: { slug: string; views: number; actions: number }[];
  products: ProductInterest[];
  searches: { term: string; searches: number; matches: number }[];
  trackingSince: string | null;
}

const TZ = sql.raw(`'Africa/Lusaka'`);

export interface VisitStep { type: string; path: string | null; label: string | null; product: string | null; at: string }
export interface Visit { id: string; visitor: string; name: string | null; source: string; device: string | null; startedAt: string; lastSeenAt: string; live: boolean; steps: VisitStep[] }

export const insightsRouter = router({
  /** The latest visits, each with what that person opened and tapped, plus the most tapped buttons. */
  visitors: adminProcedure.input(z.object({ days: z.union([z.literal(1), z.literal(7), z.literal(30), z.literal(90)]).default(1) })).query(async ({ ctx, input }) => {
    const since = sql`((now() at time zone ${TZ})::date - (${sql.raw(String(input.days))} - 1))::timestamp at time zone ${TZ}`;
    const staff = sql`select s2.visitor_id from attribution_sessions s2 join profiles p2 on p2.id = s2.profile_id where p2.role = 'admin'`;
    const iso = (col: string) => sql.raw(`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`);
    const visits = await rows<Visit>(ctx.db, sql`
      select s.id, left(s.visitor_id::text, 4) as visitor, p.name, coalesce(s.source, s.referrer_host, s.channel_group) as source, s.device,
        ${iso("s.started_at")} as "startedAt", ${iso("s.last_seen_at")} as "lastSeenAt",
        s.last_seen_at >= now() - interval '5 minutes' as live,
        (select coalesce(json_agg(t order by t.id), '[]'::json) from (
          select e.id, e.type, e.path, e.label, pr.name as product, ${iso("e.created_at")} as at
          from attribution_events e left join products pr on pr.id = e.product_id
          where e.session_id = s.id order by e.id desc limit 40) t) as steps
      from attribution_sessions s left join profiles p on p.id = s.profile_id
      where s.last_seen_at >= ${since} and s.visitor_id not in (${staff})
        -- same rule as the report: skip visits that look automated
        and (coalesce(s.device, '') <> 'desktop' or s.referrer_host is not null or s.channel_group <> 'direct' or s.campaign is not null
          or (select count(*) from attribution_events e where e.session_id = s.id) >= 2)
      order by s.last_seen_at desc limit 50`);
    const taps = await rows<{ label: string; path: string; taps: number; people: number }>(ctx.db, sql`
      select e.label, coalesce(e.path, '/') as path, count(*)::int as taps, count(distinct s.visitor_id)::int as people
      from attribution_events e join attribution_sessions s on s.id = e.session_id
      where e.type = 'click' and e.label is not null and e.created_at >= ${since} and s.visitor_id not in (${staff})
      group by 1, 2 order by 3 desc, 1 limit 20`);
    return { visits, taps };
  }),

  report: adminProcedure.input(z.object({ days: z.union([z.literal(1), z.literal(7), z.literal(30), z.literal(90)]).default(7) })).query(async ({ ctx, input }) => {
    const days = sql.raw(String(input.days)); // one of four literals, safe to inline
    const row = await one<{ report: InsightsReport }>(ctx.db, sql`
      with bounds as (
        select ((now() at time zone ${TZ})::date - (${days} - 1))::timestamp at time zone ${TZ} as cur,
               ((now() at time zone ${TZ})::date - (2 * ${days} - 1))::timestamp at time zone ${TZ} as prev
      ),
      staff as (
        select distinct s.visitor_id from attribution_sessions s join profiles p on p.id = s.profile_id where p.role = 'admin'
      ),
      raw as (
        select s.id, s.visitor_id, case when s.source in ('chatgpt', 'chatgpt.com') then 'ai_search' else s.channel_group end as channel_group, case when s.source = 'chatgpt.com' then 'chatgpt' else s.source end as source, s.campaign, s.referrer_host, s.device, s.landing_path, s.started_at,
          count(e.id) as events,
          count(*) filter (where e.type = 'product_view') as pv,
          count(*) filter (where e.type = 'wa_click') as wa,
          count(*) filter (where e.type = 'add_to_cart') as cart,
          count(*) filter (where e.type = 'checkout_start') as checkout,
          count(*) filter (where e.type = 'purchase') as bought
        from attribution_sessions s left join attribution_events e on e.session_id = s.id
        where s.started_at >= (select prev from bounds) and s.visitor_id not in (select visitor_id from staff)
        group by s.id
      ),
      flagged as (
        select raw.*, started_at >= (select cur from bounds) as is_cur,
          (coalesce(device, '') <> 'desktop' or referrer_host is not null or channel_group <> 'direct' or campaign is not null
            or events >= 2 or wa + cart + checkout + bought > 0) as human
        from raw
      ),
      seen as (select * from flagged where human),
      cur as (select * from seen where is_cur),
      ev as (
        select e.type, e.product_id, e.category_slug, e.path, e.created_at, c.visitor_id
        from attribution_events e join cur c on c.id = e.session_id
      ),
      totals as (
        select is_cur, json_build_object(
          'visitors', count(distinct visitor_id), 'visits', count(*), 'productViews', coalesce(sum(pv), 0),
          'whatsapp', coalesce(sum(wa), 0), 'carts', coalesce(sum(cart), 0), 'checkouts', coalesce(sum(checkout), 0), 'orders', coalesce(sum(bought), 0)) as j
        from seen group by is_cur
      ),
      blank as (select json_build_object('visitors', 0, 'visits', 0, 'productViews', 0, 'whatsapp', 0, 'carts', 0, 'checkouts', 0, 'orders', 0) as j),
      series as (
        select to_char(d, 'YYYY-MM-DD') as day, count(distinct c.visitor_id) as visitors, coalesce(sum(c.pv), 0) as "productViews", coalesce(sum(c.wa + c.cart), 0) as actions
        from generate_series((now() at time zone ${TZ})::date - greatest(${days}, 7) + 1, (now() at time zone ${TZ})::date, interval '1 day') d
        left join seen c on (c.started_at at time zone ${TZ})::date = d::date
        group by d order by d
      ),
      sold as (
        select oi.product_id, sum(oi.quantity) as units from order_items oi join orders o on o.id = oi.order_id
        where o.status in ('paid','processing','shipped','delivered') and (o.created_at at time zone 'UTC') >= (select cur from bounds)
        group by oi.product_id
      ),
      prod as (
        select product_id,
          count(*) filter (where type = 'product_view') as views,
          count(distinct visitor_id) filter (where type = 'product_view') as viewers,
          count(*) filter (where type = 'add_to_cart') as carts,
          count(*) filter (where type = 'wa_click') as whatsapp
        from ev where product_id is not null group by product_id
      ),
      terms as (
        select lower(btrim(substr(path, 9))) as term, count(distinct visitor_id) as searches
        from ev where path like '/shop?q=%' group by 1 order by 2 desc, 1 limit 25
      )
      select json_build_object(
        'totals', coalesce((select j from totals where is_cur), (select j from blank)),
        'previous', coalesce((select j from totals where not is_cur), (select j from blank)),
        'automated', (select count(*) from flagged where is_cur and not human),
        'live', (select count(distinct visitor_id) from ev where created_at >= now() - interval '30 minutes'),
        'returning', (select count(distinct c.visitor_id) from cur c where exists (
            select 1 from attribution_sessions o where o.visitor_id = c.visitor_id and o.id <> c.id and o.started_at < c.started_at)),
        'funnel', (select json_build_object(
            'visitors', count(distinct visitor_id),
            'viewedProduct', count(distinct visitor_id) filter (where pv > 0),
            'interested', count(distinct visitor_id) filter (where wa + cart > 0),
            'checkout', count(distinct visitor_id) filter (where checkout > 0),
            'ordered', count(distinct visitor_id) filter (where bought > 0)) from cur),
        'series', (select coalesce(json_agg(series), '[]'::json) from series),
        'channels', (select coalesce(json_agg(t), '[]'::json) from (
            select channel_group as channel, coalesce(source, referrer_host) as source, count(distinct visitor_id) as visitors,
              count(distinct visitor_id) filter (where wa + cart > 0) as interested
            from cur group by 1, 2 order by 3 desc limit 12) t),
        'campaigns', (select coalesce(json_agg(t), '[]'::json) from (
            select campaign, source, count(distinct visitor_id) as visitors, coalesce(sum(pv), 0) as "productViews",
              count(distinct visitor_id) filter (where wa + cart > 0) as interested
            from cur where campaign is not null group by 1, 2 order by 3 desc limit 20) t),
        'devices', (select coalesce(json_agg(t), '[]'::json) from (
            select coalesce(device, 'unknown') as device, count(distinct visitor_id) as visitors from cur group by 1 order by 2 desc) t),
        'hours', (select coalesce(json_agg(t), '[]'::json) from (
            select extract(hour from created_at at time zone ${TZ})::int as hour, count(distinct visitor_id) as visitors from ev group by 1 order by 1) t),
        'landings', (select coalesce(json_agg(t), '[]'::json) from (
            select coalesce(landing_path, '/') as path, count(distinct visitor_id) as visitors from cur group by 1 order by 2 desc limit 8) t),
        'categories', (select coalesce(json_agg(t), '[]'::json) from (
            select coalesce(ev.category_slug, p.category_slug) as slug,
              count(*) filter (where ev.type in ('category_view','product_view')) as views,
              count(*) filter (where ev.type in ('add_to_cart','wa_click')) as actions
            from ev left join products p on p.id = ev.product_id
            where coalesce(ev.category_slug, p.category_slug) is not null and coalesce(ev.category_slug, p.category_slug) <> 'all'
            group by 1 order by 2 desc limit 10) t),
        'products', (select coalesce(json_agg(t), '[]'::json) from (
            select p.id, p.name, p.image, p.price::float8 as price, p.stock, prod.views, prod.viewers, prod.carts, prod.whatsapp, coalesce(sold.units, 0) as sold
            from prod join products p on p.id = prod.product_id left join sold on sold.product_id = p.id
            order by prod.views + 5 * (prod.carts + prod.whatsapp) desc, p.id limit 100) t),
        'searches', (select coalesce(json_agg(t), '[]'::json) from (
            select term, searches, (select count(*) from products p where p.is_active and p.status = 'approved'
              and position(terms.term in lower(p.name)) > 0) as matches
            from terms where term <> '') t),
        'trackingSince', (select to_char(min(started_at) at time zone ${TZ}, 'YYYY-MM-DD') from attribution_sessions)
      ) as report`);
    return row!.report;
  }),
});
