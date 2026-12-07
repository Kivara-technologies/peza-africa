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

// ── Private documents (employer verification evidence) ──────────────────────
// A PRIVATE bucket: files are never public. Admins view them through
// short-lived signed URLs (privateDocUrl).

const DOC_BUCKET = "employer-docs";
const DOC_MAX_BYTES = 5 * 1024 * 1024;
const DOC_TYPES: Record<string, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };
let docBucketReady = false;

/** Check a data URL is a PDF/JPEG/PNG under 5 MB, by declared type AND file signature. Pure, for tests. */
export function parseDocDataUrl(dataUrl: string): { mime: string; ext: string; bytes: Buffer } {
  const m = dataUrl.match(/^data:(application\/pdf|image\/jpeg|image\/png);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw new TRPCError({ code: "BAD_REQUEST", message: "Upload a PDF, JPEG or PNG file" });
  const bytes = Buffer.from(m[2], "base64");
  if (bytes.length > DOC_MAX_BYTES) throw new TRPCError({ code: "BAD_REQUEST", message: "File is too large (5 MB max)" });
  const sig = bytes.subarray(0, 4).toString("hex");
  const ok = (m[1] === "application/pdf" && bytes.subarray(0, 4).toString("latin1") === "%PDF") || (m[1] === "image/jpeg" && sig.startsWith("ffd8ff")) || (m[1] === "image/png" && sig === "89504e47");
  if (!ok) throw new TRPCError({ code: "BAD_REQUEST", message: "That file doesn't look like a real PDF, JPEG or PNG" });
  return { mime: m[1], ext: DOC_TYPES[m[1]], bytes };
}

export async function uploadPrivateDoc(ownerKey: string, dataUrl: string): Promise<string> {
  const { mime, ext, bytes } = parseDocDataUrl(dataUrl);
  const s = storage();
  if (!docBucketReady) {
    const { error } = await s.getBucket(DOC_BUCKET);
    if (error) {
      const { error: createError } = await s.createBucket(DOC_BUCKET, { public: false, fileSizeLimit: DOC_MAX_BYTES, allowedMimeTypes: Object.keys(DOC_TYPES) });
      if (createError && !/already exists/i.test(createError.message)) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Couldn't prepare document storage" });
    }
    docBucketReady = true;
  }
  const path = `${ownerKey}/${Date.now()}-${randomUUID().slice(0, 8)}.${ext}`;
  const { error } = await s.from(DOC_BUCKET).upload(path, bytes, { contentType: mime, upsert: false });
  if (error) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Upload failed, please try again" });
  return path;
}

/** A link to a private document that works for 10 minutes. */
export async function privateDocUrl(path: string): Promise<string> {
  const { data, error } = await storage().from(DOC_BUCKET).createSignedUrl(path, 600);
  if (error || !data) throw new TRPCError({ code: "NOT_FOUND", message: "Document not found" });
  return data.signedUrl;
}
