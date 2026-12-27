import { createClient } from "@wazootech/worlds-client";
import type { AppEnv } from "../env";

/** worldsApiBase returns the worlds-api base URL without a trailing slash. */
export function worldsApiBase(env: AppEnv["Bindings"]): string {
  if (!env.WORLDS_API_URL?.trim()) throw new Error("World service unavailable");
  return env.WORLDS_API_URL.replace(/\/+$/, "");
}

/**
 * worldsAdminClient returns a `@wazootech/worlds-client` instance configured for the
 * worlds-api admin surface, authenticated with the service admin key.
 */
export function worldsAdminClient(env: AppEnv["Bindings"]) {
  return createClient({
    baseUrl: worldsApiBase(env),
    auth: env.WORLDS_API_ADMIN_KEY,
  });
}

/**
 * worldsApiErrorDetail extracts `{ code, message }` from a worlds-api client
 * result, mirroring the error-body contract used across worlds-api routes
 * (`{ error: { code, message } }`). Falls back to a status-derived code and
 * message when the payload is missing or unparseable.
 */
export function worldsApiErrorDetail(result: {
  error?: unknown;
  response?: Response;
}): { code: string; message: string } {
  const status = result.response?.status;
  const defaultCode = `WORLDS_API_${status ?? "ERR"}`;
  const defaultMessage = `worlds-api returned ${status ?? "an error"}`;
  const body = result.error as
    | { error?: { code?: string; message?: string } | string; message?: string }
    | undefined;
  if (body && typeof body === "object") {
    const inner = body.error;
    if (typeof inner === "string") {
      return { code: defaultCode, message: inner };
    }
    if (inner && typeof inner === "object") {
      return {
        code: typeof inner.code === "string" ? inner.code : defaultCode,
        message:
          typeof inner.message === "string" ? inner.message : defaultMessage,
      };
    }
    if (typeof body.message === "string") {
      return { code: defaultCode, message: body.message };
    }
  }
  return { code: defaultCode, message: defaultMessage };
}

/** worldsApiError returns only the message from a worlds-api client result. */
export function worldsApiError(result: {
  error?: unknown;
  response?: Response;
}): string {
  return worldsApiErrorDetail(result).message;
}

/** worldsApiToolError keeps the worlds-api error code for MCP callers. */
export function worldsApiToolError(
  result: { error?: unknown; response?: Response },
  fallback: string,
): Error {
  const detail = worldsApiErrorDetail(result);
  return new Error(`${fallback}: ${detail.code} ${detail.message}`);
}

/** WorldAnswer is a worlds-api answer, and whether it leaves out results. */
export interface WorldAnswer {
  body: unknown;
  truncated: boolean;
}
