import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { TRPCError } from "@trpc/server";

const BUCKET = "story-images";
const MAX_BYTES = 3 * 1024 * 1024;
const TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

let client: SupabaseClient | null = null;
let bucketReady = false;

function storage() {
  if (!client) {
    const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Image uploads aren't set up on this server" });
    client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return client.storage;
}

async function ensureBucket() {
  if (bucketReady) return;
  const s = storage();
  const { error } = await s.getBucket(BUCKET);
  if (error) {
    const { error: createError } = await s.createBucket(BUCKET, { public: true, fileSizeLimit: MAX_BYTES, allowedMimeTypes: Object.keys(TYPES) });
    if (createError && !/already exists/i.test(createError.message)) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Couldn't prepare image storage" });
  }
  bucketReady = true;
}

/** Store a story image sent as a data URL (the page shrinks it first). Returns its public URL. */
export async function uploadStoryImage(userId: string, dataUrl: string): Promise<string> {
  const m = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw new TRPCError({ code: "BAD_REQUEST", message: "Send a JPEG, PNG or WebP image" });
  const bytes = Buffer.from(m[2], "base64");
  if (bytes.length > MAX_BYTES) throw new TRPCError({ code: "BAD_REQUEST", message: "Image is too large (3 MB max)" });
  await ensureBucket();
  const path = `${userId}/${Date.now()}-${randomUUID().slice(0, 8)}.${TYPES[m[1]]}`;
  const s = storage().from(BUCKET);
  const { error } = await s.upload(path, bytes, { contentType: m[1], cacheControl: "31536000", upsert: false });
  if (error) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Upload failed, please try again" });
  return s.getPublicUrl(path).data.publicUrl;
}
