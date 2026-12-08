// Audit trail and model-output validation. Nothing a model says reaches the database or a customer
// until it parses against a zod schema; both outcomes are written to agent_events.
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { one, type Db } from "../lib/sql.js";
import type { AgentId } from "./types.js";

export async function recordEvent(db: Db, e: {
  agent: AgentId; eventType: string; level?: "info" | "warn" | "error"; taskId?: string | null; leadId?: string | null;
  model?: string | null; promptVersion?: string | null; validation?: "passed" | "rejected" | "not_applicable" | null; detail?: Record<string, unknown>;
}) {
  await db.execute(sql`insert into agent_events (agent, event_type, level, task_id, lead_id, model, prompt_version, validation, detail)
    values (${e.agent}, ${e.eventType}, ${e.level ?? "info"}, ${e.taskId ?? null}, ${e.leadId ?? null}, ${e.model ?? null},
      ${e.promptVersion ?? null}, ${e.validation ?? null}, ${JSON.stringify(e.detail ?? {})}::jsonb)`);
}

/** Strip a ```json fence if the model added one, then JSON.parse. */
function parseJsonLoose(raw: string): unknown {
  const m = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return JSON.parse((m ? m[1] : raw).trim());
}

export type Validated<T> = { ok: true; data: T } | { ok: false; error: string };

/** Validate model output and log the result. Callers act only on { ok: true }. */
export async function validateModelOutput<S extends z.ZodTypeAny>(db: Db, schema: S, raw: string | null, ctx: {
  agent: AgentId; taskId?: string | null; leadId?: string | null; model?: string | null; promptVersion: string;
}): Promise<Validated<z.infer<S>>> {
  let result: Validated<z.infer<S>>;
  if (raw == null) result = { ok: false, error: "model_unavailable" };
  else {
    try {
      const parsed = schema.safeParse(parseJsonLoose(raw));
      result = parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
    } catch {
      result = { ok: false, error: "not_json" };
    }
  }
  await recordEvent(db, {
    agent: ctx.agent, taskId: ctx.taskId, leadId: ctx.leadId, model: ctx.model, promptVersion: ctx.promptVersion,
    eventType: "model_output", level: result.ok ? "info" : "warn", validation: result.ok ? "passed" : "rejected",
    detail: result.ok ? {} : { error: result.error },
  });
  return result;
}

/** Kill switch: an agent does nothing unless an admin enabled it. Shadow mode never contacts anyone. */
export async function agentSetting(db: Db, agent: AgentId) {
  return (await one<{ enabled: boolean; mode: "shadow" | "live"; dailyBudget: number }>(db, sql`
    select enabled, mode, daily_budget as "dailyBudget" from agent_settings where agent = ${agent}`)) ?? { enabled: false, mode: "shadow" as const, dailyBudget: 0 };
}
