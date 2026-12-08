// Durable agent task queue on Postgres. Same pattern as the notification outbox:
// idempotent enqueue, atomic claim with FOR UPDATE SKIP LOCKED, leases that expire, backoff, dead-lettering.
import { sql } from "drizzle-orm";
import { one, rows, type Db } from "../lib/sql.js";
import type { AgentId } from "./types.js";

export interface AgentTask<P = Record<string, unknown>> {
  id: string; agent: AgentId; taskType: string; attempts: number; maxAttempts: number; leadId: string | null; payload: P;
}

/** Insert once per idempotency key. Returns the task id and whether it was new. */
export async function enqueue(db: Db, t: { agent: AgentId; taskType: string; idempotencyKey: string; payload?: Record<string, unknown>; leadId?: string | null; priority?: number; runAfter?: Date; maxAttempts?: number }) {
  const inserted = await one<{ id: string }>(db, sql`
    insert into agent_tasks (agent, task_type, idempotency_key, payload, lead_id, priority, run_after, max_attempts)
    values (${t.agent}, ${t.taskType}, ${t.idempotencyKey}, ${JSON.stringify(t.payload ?? {})}::jsonb, ${t.leadId ?? null},
      ${t.priority ?? 100}, ${(t.runAfter ?? new Date()).toISOString()}::timestamptz, ${t.maxAttempts ?? 5})
    on conflict (idempotency_key) do nothing returning id`);
  if (inserted) return { id: inserted.id, created: true };
  const existing = await one<{ id: string }>(db, sql`select id from agent_tasks where idempotency_key = ${t.idempotencyKey}`);
  return { id: existing!.id, created: false };
}

/** Claim up to `limit` due tasks for one agent. Also reclaims tasks whose lease expired (worker died). */
export async function claim(db: Db, agent: AgentId, limit: number, opts: { leaseSeconds?: number; workerId?: string; now?: Date } = {}): Promise<AgentTask[]> {
  const now = (opts.now ?? new Date()).toISOString();
  const lease = new Date((opts.now ?? new Date()).getTime() + (opts.leaseSeconds ?? 60) * 1000).toISOString();
  return rows<AgentTask>(db, sql`
    with due as (
      select id from agent_tasks
      where agent = ${agent} and run_after <= ${now}::timestamptz
        and (status = 'pending' or (status = 'running' and lease_until < ${now}::timestamptz))
      order by priority asc, run_after asc
      limit ${Math.max(1, Math.min(limit, 100))}
      for update skip locked
    )
    update agent_tasks t set status = 'running', attempts = t.attempts + 1, lease_until = ${lease}::timestamptz,
      locked_by = ${opts.workerId ?? null}, started_at = coalesce(t.started_at, ${now}::timestamptz)
    from due where t.id = due.id
    returning t.id, t.agent, t.task_type as "taskType", t.attempts, t.max_attempts as "maxAttempts", t.lead_id as "leadId", t.payload`);
}

export async function complete(db: Db, taskId: string, result: Record<string, unknown> = {}) {
  await db.execute(sql`update agent_tasks set status = 'done', result = ${JSON.stringify(result)}::jsonb, lease_until = null,
    finished_at = now(), last_error = null where id = ${taskId} and status = 'running'`);
}

export const backoffSeconds = (attempt: number) => [30, 120, 600, 1800, 7200][Math.min(Math.max(attempt, 1), 5) - 1];

/** Record a failure: retry later with backoff, or dead-letter when out of attempts / permanent. */
export async function fail(db: Db, task: Pick<AgentTask, "id" | "attempts" | "maxAttempts">, error: string, opts: { permanent?: boolean; now?: Date } = {}) {
  const dead = opts.permanent || task.attempts >= task.maxAttempts;
  const next = new Date((opts.now ?? new Date()).getTime() + backoffSeconds(task.attempts) * 1000).toISOString();
  await db.execute(sql`update agent_tasks set status = ${dead ? "dead" : "pending"}, last_error = ${error.slice(0, 2000)},
    lease_until = null, run_after = ${next}::timestamptz, finished_at = ${dead ? sql`now()` : sql`null`}
    where id = ${task.id}`);
  return dead ? "dead" : "retry";
}

export async function queueStats(db: Db) {
  return rows<{ agent: string; status: string; n: number }>(db, sql`select agent, status, count(*)::int as n from agent_tasks group by 1, 2 order by 1, 2`);
}
