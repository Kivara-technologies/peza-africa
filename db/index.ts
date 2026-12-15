import "dotenv/config";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";

const connectionString = process.env.DATABASE_URL || "postgres://preview:preview@localhost:5432/preview";

if (!process.env.DATABASE_URL) {
  // eslint-disable-next-line no-console
  console.warn("DATABASE_URL is missing; database-backed actions are disabled in preview.");
}

// `prepare: false` is required when using Supabase's connection pooler (pgbouncer / port 6543).
// Supabase rejects unencrypted connections; a local Postgres usually has no TLS.
const isLocal = /@(localhost|127.0.0.1)[:/]/.test(connectionString);
// Serverless: each warm instance keeps its own connections, so keep the per-instance pool small, drop idle
// connections quickly and fail fast. Without connect_timeout a stuck connection waits out the whole 30 s
// function limit, which showed up as "Task timed out after 30 seconds" on /api/[...path].
const client = postgres(connectionString, {
  prepare: false,
  ssl: isLocal ? false : "require",
  max: 3,
  idle_timeout: 20,
  max_lifetime: 60 * 5,
  connect_timeout: 10,
});

export const db = drizzle(client, { schema });
export * as schema from "./schema.js";
