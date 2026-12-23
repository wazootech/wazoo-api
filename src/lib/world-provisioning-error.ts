import type { Context } from "hono";
import type { AppEnv } from "../env";
import { respond } from "./http";
import { worldsApiErrorDetail } from "./worlds-client";

/**
 * provisioningError answers a create that worlds-api refused. SERVICE_UNAVAILABLE
 * means that the database for the world can't be used now, and nothing was
 * created. It stays a 503, with what worlds-api says about trying again.
 */
export function provisioningError(
  c: Context<AppEnv>,
  result: { error?: unknown; response?: Response },
) {
  const { code, message } = worldsApiErrorDetail(result);
  if (result.response?.status !== 503 || code !== "SERVICE_UNAVAILABLE") {
    return respond(
      c,
      { error: { code: "WORLD_PROVISIONING_FAILED", message } },
      502,
    );
  }
  const detail = result.error as { error?: { retryable?: unknown } } | null;
  const retryable = detail?.error?.retryable;
  return respond(
    c,
    {
      error: {
        code: "WORLD_DATABASE_UNAVAILABLE",
        message,
        retryable: typeof retryable === "boolean" ? retryable : undefined,
      },
    },
    503,
  );
}
