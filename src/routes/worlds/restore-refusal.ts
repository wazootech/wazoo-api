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

type Result = { error?: unknown; response?: Response };

/**
 * Whether worlds-api itself says this about a world. Its code is the same for an
 * unknown route, so the message must match too; a code of its own would be better.
 */
function saysNotFound(result: Result, message: string): boolean {
  const detail = worldsApiErrorDetail(result);
  return (
    result.response?.status === 404 &&
    detail.code === "NOT_FOUND" &&
    detail.message === message
  );
}

/**
 * restoreRefusal passes on why worlds-api refused a restore when that is about
 * the world, so that nobody takes it for an outage. `read` is its answer when
 * asked for the world after that. Only if both say clearly that there is no such
 * world, it is gone. Everything unclear is a failure on our side, and logged.
 */
export function restoreRefusal(restored: Result, read: Result): RestoreRefusal {
  const { code, message } = worldsApiErrorDetail(restored);
  const status = restored.response?.status;
  if (status === 409 && code === "WORLD_RESTORE_BLOCKED") {
    return { status, error: { code, message } };
  }
  if (
    saysNotFound(restored, "Deleted world not found") &&
    saysNotFound(read, "World not found")
  ) {
    const gone = "This World's data no longer exists, so it can't be restored.";
    return { status: 410, error: { code: "WORLD_GONE", message: gone } };
  }
  const unavailable = databaseUnavailable(restored);
  if (unavailable) return { status: 503, error: unavailable };
  console.error("worlds-api did not restore a world", {
    status,
    code,
    message,
  });
  return {
    status: 502,
    error: {
      code: "WORLD_UNDELETE_FAILED",
      message: "Your World was not restored. Try again in a moment.",
    },
  };
}

/** respondRefusal answers with a refusal. */
export const respondRefusal = (
  c: Context<AppEnv>,
  { status, error }: RestoreRefusal,
) => respond(c, { error }, status);
