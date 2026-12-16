import { z } from "zod";
import { router, publicProcedure } from "../trpc.js";
import { schema } from "../../db/index.js";
import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { visibleProduct } from "../lib/catalog.js";
import { takeTurns } from "../../shared/takeTurns.js";

export const productRouter = router({
  list: publicProcedure
    .input(
      z.object({
        category: z.string().optional(),
        search: z.string().optional(),
        sort: z.enum(["newest", "price-asc", "price-desc", "rating"]).default("newest"),
        // Optional pagination — defaults preserve today's behavior for any
        // caller that doesn't pass these, just with a sane upper bound
        // instead of an unbounded "return the whole catalog" query.
        limit: z.number().int().min(1).max(200).default(100),
        offset: z.number().int().min(0).default(0),
      }),
    )
    .query(async ({ ctx, input }) => {
      const conditions: (SQL | undefined)[] = [visibleProduct];
      if (input.category) {
        // A parent category (e.g. "beauty") also lists the products filed under its
        // sub-categories (e.g. "mens-perfume"), so shoppers browsing the parent see everything.
        // One round trip: the sub-category lookup is a subquery instead of two extra queries
        // (the homepage fires about 8 of these at once, and each extra hop is a network round trip).
        conditions.push(
          or(
            eq(schema.products.categorySlug, input.category),
            inArray(
              schema.products.categorySlug,
              sql`(select c.slug from categories c where c.parent_id = (select p.id from categories p where p.slug = ${input.category} limit 1))`,
            ),
          ),
        );
      }
      if (input.search) {
        conditions.push(
          or(
            ilike(schema.products.name, `%${input.search}%`),
            ilike(schema.products.description, `%${input.search}%`),
          ),
        );
      }

      const orderBy =
        input.sort === "price-asc"
          ? asc(schema.products.price)
          : input.sort === "price-desc"
            ? desc(schema.products.price)
            : input.sort === "rating"
              ? desc(schema.products.rating)
              : desc(schema.products.createdAt);

      return ctx.db
        .select()
        .from(schema.products)
        .where(and(...conditions))
        .orderBy(orderBy)
        .limit(input.limit)
        .offset(input.offset);
    }),

  byId: publicProcedure.input(z.object({ id: z.number() })).query(async ({ ctx, input }) => {
    const [product] = await ctx.db
      .select()
      .from(schema.products)
      .where(and(eq(schema.products.id, input.id), visibleProduct))
      .limit(1);
    return product ?? null;
  }),

  // Homepage "Trending Now": only what a product card and the cart read (no descriptions, which are
  // long spec sheets), with categories taking turns so one bulk import can't fill the whole row.
  featured: publicProcedure.query(async ({ ctx }) => {
    const p = schema.products;
    const found = await ctx.db
      .select({
        id: p.id, name: p.name, price: p.price, comparePrice: p.comparePrice, image: p.image, realPhoto: p.realPhoto,
        rating: p.rating, reviewCount: p.reviewCount, vendor: p.vendor, whatsappNumber: p.whatsappNumber,
        laybyMonths: p.laybyMonths, stock: p.stock, isDeal: p.isDeal, categorySlug: p.categorySlug,
      })
      .from(p)
      .where(and(eq(p.featured, true), visibleProduct))
      .orderBy(desc(p.createdAt), desc(p.id))
      .limit(200);
    return takeTurns(found, (x) => x.categorySlug ?? "").slice(0, 10);
  }),

  deals: publicProcedure.query(({ ctx }) => {
    return ctx.db
      .select()
      .from(schema.products)
      .where(and(eq(schema.products.isDeal, true), visibleProduct))
      .orderBy(desc(schema.products.createdAt))
      .limit(20);
  }),
});
