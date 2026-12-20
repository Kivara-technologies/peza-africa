import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { sql } from "drizzle-orm";
import { router, publicProcedure, supabaseAdmin } from "../trpc.js";
import { limit } from "../lib/rateLimit.js";
import { rows } from "../lib/sql.js";
import { normalizeZambianPhone, maskPhone } from "../lib/phone.js";
import { OTP_MAX_ATTEMPTS, OTP_TTL_MS, codeMatches, generateCode, hashCode, otpSecret, phoneToEmail, sendSms, smsText } from "../lib/sellerAuth.js";

const phoneInput = z.string().trim().min(9, "Enter your phone number").max(24);

/** Seller sign-up by phone: send a code, check it, hand back a one-time token the page turns into a session. */
export const sellRouter = router({
  requestCode: publicProcedure.input(z.object({ phone: phoneInput })).mutation(async ({ ctx, input }) => {
    const phone = normalizeZambianPhone(input.phone);
    if (!phone) throw new TRPCError({ code: "BAD_REQUEST", message: "Enter a valid Zambian phone number, like 097 123 4567" });
    const secret = otpSecret();
    if (!secret) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Phone sign-up isn't set up yet. Please use email for now." });

    // Cost and abuse control: SMS costs money, so cap by number and by caller.
    await limit(ctx.db, `otp:phone:${phone}`, 3, 10 * 60_000, "Too many codes for this number. Please wait 10 minutes.");
    await limit(ctx.db, `otp:ip:${ctx.ip}`, 10, 60 * 60_000, "Too many attempts. Please try again later.");

    const code = generateCode();
    const [row] = await rows<{ id: string }>(ctx.db, sql`insert into seller_otps (phone, code_hash, expires_at)
      values (${phone}, ${hashCode(phone, code, secret)}, now() + ${`${OTP_TTL_MS} milliseconds`}::interval) returning id`);

    const sent = await sendSms(phone, smsText(code));
    if (!sent.ok) {
      await ctx.db.execute(sql`delete from seller_otps where id = ${row.id}`);
      throw new TRPCError({
        code: sent.notConfigured ? "PRECONDITION_FAILED" : "BAD_GATEWAY",
        message: sent.notConfigured ? "Phone sign-up isn't set up yet. Please use email for now." : "We couldn't send the code. Check the number, or sign up with email instead.",
      });
    }
    return { sent: true as const, to: maskPhone(phone), expiresInMinutes: OTP_TTL_MS / 60_000 };
  }),

  verifyCode: publicProcedure.input(z.object({ phone: phoneInput, code: z.string().trim().regex(/^\d{6}$/, "The code is 6 digits"), name: z.string().trim().max(120).optional() })).mutation(async ({ ctx, input }) => {
    const phone = normalizeZambianPhone(input.phone);
    const secret = otpSecret();
    if (!phone || !secret) throw new TRPCError({ code: "BAD_REQUEST", message: "Enter a valid Zambian phone number" });
    await limit(ctx.db, `otpv:ip:${ctx.ip}`, 30, 60 * 60_000, "Too many attempts. Please try again later.");

    const bad = new TRPCError({ code: "UNAUTHORIZED", message: "That code isn't right or has expired. Ask for a new one." });
    const [otp] = await rows<{ id: string; code_hash: string; attempts: number }>(ctx.db, sql`
      select id, code_hash, attempts from seller_otps
      where phone = ${phone} and consumed_at is null and expires_at > now()
      order by created_at desc limit 1`);
    if (!otp || otp.attempts >= OTP_MAX_ATTEMPTS) throw bad;

    if (!codeMatches(phone, input.code, otp.code_hash, secret)) {
      await ctx.db.execute(sql`update seller_otps set attempts = attempts + 1 where id = ${otp.id}`);
      throw bad;
    }
    // Single use: only one request can flip consumed_at.
    const [claimed] = await rows<{ id: string }>(ctx.db, sql`update seller_otps set consumed_at = now() where id = ${otp.id} and consumed_at is null returning id`);
    if (!claimed) throw bad;

    const email = phoneToEmail(phone);
    const created = await supabaseAdmin.auth.admin.createUser({
      email, email_confirm: true,
      user_metadata: { signup_method: "phone", phone, ...(input.name ? { name: input.name } : {}) },
    });
    // "Already registered" is the normal case for a returning seller.
    if (created.error && !/already|exists|registered/i.test(created.error.message)) {
      console.error(`[sell] could not create user for ${maskPhone(phone)}: ${created.error.message}`);
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "We couldn't sign you in. Please try again." });
    }
    const link = await supabaseAdmin.auth.admin.generateLink({ type: "magiclink", email });
    const tokenHash = link.data?.properties?.hashed_token;
    if (link.error || !tokenHash) {
      console.error(`[sell] could not start a session for ${maskPhone(phone)}: ${link.error?.message ?? "no token"}`);
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "We couldn't sign you in. Please try again." });
    }
    return { tokenHash };
  }),
});
