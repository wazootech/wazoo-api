import { worldsApiErrorDetail } from "./worlds-client";

/** toolResult serializes a successful tool response. */
export function toolResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

/** toolError reports a failed tool invocation. */
export function toolError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

interface WorldsApiFailure {
  error?: unknown;
  response?: Response;
}

/** worldsApiToolError preserves the data plane error code for MCP callers. */
export function worldsApiToolError(
  res: WorldsApiFailure,
  fallback: string,
): Error {
  const detail = worldsApiErrorDetail(res);
  return new Error(`${fallback}: ${detail.code} ${detail.message}`);
}
