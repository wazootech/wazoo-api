import type { Context } from "hono";
import type { AppEnv } from "../../env";
import { respond } from "../../lib/http";
import { databaseUnavailable } from "../../lib/world-provisioning-error";
import { worldsApiErrorDetail } from "../../lib/worlds-client";

/** RestoreRefusal is how we answer a restore that worlds-api did not do. */
export interface RestoreRefusal {
  status: 409 | 410 | 502 | 503;
  error: { code: string; message: string; retryable?: boolean };
}

/**
 * restoreRefusal passes on why worlds-api refused a restore when that is about
 * the world, so that nobody takes it for an outage. `exists` is whether
 * worlds-api still has the world. Everything else is a failure on our side.
 */
export function restoreRefusal(
  result: { error?: unknown; response?: Response },
  exists: boolean,
): RestoreRefusal {
  const { code, message } = worldsApiErrorDetail(result);
  const status = result.response?.status;
  if (status === 409 && code === "WORLD_RESTORE_BLOCKED") {
    return { status, error: { code, message } };
  }
  if (status === 404 && !exists) {
    const gone = "This World's data no longer exists, so it can't be restored.";
    return { status: 410, error: { code: "WORLD_GONE", message: gone } };
  }
  const unavailable = databaseUnavailable(result);
  return unavailable
    ? { status: 503, error: unavailable }
    : { status: 502, error: { code: "WORLD_UNDELETE_FAILED", message } };
}

/** respondRefusal answers with a refusal. */
export const respondRefusal = (
  c: Context<AppEnv>,
  { status, error }: RestoreRefusal,
) => respond(c, { error }, status);
