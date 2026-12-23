const API = "https://api.cloudflare.com/client/v4";
const TIMEOUT_MS = 10_000;

/** CloudflareApiError is a refused or failed call. It never has the answer's text. */
export class CloudflareApiError extends Error {
  constructor(
    readonly status: number,
    readonly codes: number[],
    /** Whether Cloudflare said that the account's plan allows no more. */
    readonly limitReached: boolean,
  ) {
    super(`Cloudflare API: status ${status}, codes ${codes.join(", ")}`);
  }
}

/** Envelope is the form of every answer. */
type Envelope<T> = {
  success?: boolean;
  result?: T;
  result_info?: { total_count?: number };
  errors?: { code?: number; message?: string }[];
};

/** CloudflareApi calls Cloudflare's API with one user's sign-in. */
export type CloudflareApi = <T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: object | FormData,
) => Promise<{ result: T; total: number }>;

/**
 * cloudflareApi returns a client that stops at `deadline`, so that the access
 * can be revoked in time even when the user's request was dropped.
 */
export function cloudflareApi(
  token: string,
  deadline: AbortSignal,
): CloudflareApi {
  return async <T>(method: string, path: string, body?: object | FormData) => {
    const isForm = body instanceof FormData;
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
    };
    if (body && !isForm) headers["content-type"] = "application/json";
    let status = 0;
    let answer: Envelope<T>;
    try {
      deadline.throwIfAborted();
      const res = await fetch(`${API}${path}`, {
        method,
        headers,
        body: isForm ? body : body && JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.any([deadline, AbortSignal.timeout(TIMEOUT_MS)]),
      });
      status = res.status;
      answer = (await res.json()) as Envelope<T>;
    } catch {
      throw new CloudflareApiError(status, [], false);
    }
    if (status >= 400 || !answer.success) {
      const errors = answer.errors ?? [];
      const limitReached =
        status !== 429 &&
        errors.some((e) => /limit|maximum|exceed/i.test(e.message ?? ""));
      const codes = errors.map((e) => Number(e.code));
      throw new CloudflareApiError(status, codes, limitReached);
    }
    return {
      result: answer.result as T,
      total: answer.result_info?.total_count ?? 0,
    };
  };
}
