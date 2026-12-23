import type { Context } from "hono";
import type { AppEnv } from "../env";
import { respond } from "./http";
import { worldsApiErrorDetail } from "./worlds-client";

/**
 * databaseUnavailable is our error for a SERVICE_UNAVAILABLE of worlds-api: the
 * database for the world can't be used now. It has what
 * worlds-api says about trying again. For any other result it is undefined.
 */
export function databaseUnavailable(result: {
  error?: unknown;
  response?: Response;
}) {
  const { code, message } = worldsApiErrorDetail(result);
  if (result.response?.status !== 503 || code !== "SERVICE_UNAVAILABLE") return;
  const detail = result.error as { error?: { retryable?: unknown } } | null;
  const retryable = detail?.error?.retryable;
  return {
    code: "WORLD_DATABASE_UNAVAILABLE",
    message,
    retryable: typeof retryable === "boolean" ? retryable : undefined,
  };
}

/** provisioningError answers a create that worlds-api refused. */
export function provisioningError(
  c: Context<AppEnv>,
  result: { error?: unknown; response?: Response },
) {
  const unavailable = databaseUnavailable(result);
  if (unavailable) return respond(c, { error: unavailable }, 503);
  const { message } = worldsApiErrorDetail(result);
  return respond(
    c,
    { error: { code: "WORLD_PROVISIONING_FAILED", message } },
    502,
  );
}
