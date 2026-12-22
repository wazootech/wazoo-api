import type { Context } from "hono";
import type { AppEnv } from "../env";
import { db, id } from "./db";

interface AuditEvent {
  action: string;
  targetResourceName: string;
  outcome?: "SUCCESS" | "FAILED" | "BLOCKED";
  errorCode?: string | null;
}

/** adminAuditStatement joins an admin mutation in the same D1 transaction. */
export function adminAuditStatement(
  c: Context<AppEnv>,
  input: AuditEvent,
  uid = id(),
) {
  return {
    sql: "INSERT INTO admin_audit_events (uid, actor_token_uid, action, target_resource_name, outcome, error_code) VALUES (?, ?, ?, ?, ?, ?)",
    args: [
      uid,
      // Someone who signs up with an emailed code has no token yet.
      c.get("auth")?.tokenId ?? null,
      input.action,
      input.targetResourceName,
      input.outcome ?? "SUCCESS",
      input.errorCode ?? null,
    ],
  };
}

/** recordAdminAudit records an independent admin action. */
export async function recordAdminAudit(c: Context<AppEnv>, input: AuditEvent) {
  await db(c.env).batch([adminAuditStatement(c, input)]);
}
