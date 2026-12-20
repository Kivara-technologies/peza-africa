import { sql } from "drizzle-orm";

/**
 * Switches the product approval guard (migration 0030) to moderator mode for the current transaction.
 * Call it first inside `db.transaction`, and only from an admin-checked procedure. The setting lasts
 * until the transaction ends, so it can't leak into other requests on a pooled connection.
 */
export const MODERATOR_ON = sql`select set_config('peza.moderator', 'on', true)`;
