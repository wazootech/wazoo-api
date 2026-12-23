import type { Bindings } from "../../env";
import { ConnectError } from "./errors";

const OAUTH = "https://dash.cloudflare.com/oauth2";
const REQUIRED_SCOPES = ["d1.write", "workers-scripts.write"];
const INDEX_SCOPE = "vectorize.write";

/** OAuthConfig is our OAuth client at Cloudflare. */
export type OAuthConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
};

/** CloudflareAccess is one short sign-in. Never store, return or log it. */
export type CloudflareAccess = {
  token: string;
  /** Whether the user allowed the search index. */
  mayCreateIndex: boolean;
};

/** ACCESS_NOTICE is for a user whose sign-in we could not surely end. */
export const ACCESS_NOTICE =
  "Wazoo could not confirm that its access to your Cloudflare account ended. To end it, sign in to Cloudflare, open https://dash.cloudflare.com/?to=/profile/access-management/authorization and revoke Wazoo.";

/** AccessReport says whether an access may still be open. */
export type AccessReport = { mayRemain: boolean };

/** Remembers that an access may still be open, for the user and for us. */
function mayRemain(report: AccessReport, step: string, reason: string): void {
  report.mayRemain = true;
  console.error("a Cloudflare sign-in may still be open", { step, reason });
}

const nameOf = (error: unknown) =>
  error instanceof Error ? error.name : "unknown";

/** oauthConfig returns our OAuth client, or null when connecting is not turned on. */
export function oauthConfig(env: Bindings): OAuthConfig | null {
  if (env.CLOUDFLARE_CONNECT_ENABLED !== "true") return null;
  const clientId = env.CLOUDFLARE_OAUTH_CLIENT_ID;
  const clientSecret = env.CLOUDFLARE_OAUTH_CLIENT_SECRET;
  const base = env.CONSOLE_URL?.replace(/\/+$/, "");
  if (!clientId || !clientSecret || !base) return null;
  const redirectUri = `${base}/cloudflare/callback`;
  return { clientId, clientSecret, redirectUri };
}

/** authorizeUrl is Cloudflare's sign-in page for one attempt. */
export function authorizeUrl(
  config: OAuthConfig,
  state: string,
  codeChallenge: string,
): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    // No offline_access: we want no lasting access.
    scope: [...REQUIRED_SCOPES, INDEX_SCOPE].join(" "),
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });
  return `${OAUTH}/auth?${query}`;
}

function post(
  config: OAuthConfig,
  path: "token" | "revoke",
  body: Record<string, string>,
  timeoutMs: number,
): Promise<Response> {
  const credentials = [config.clientId, config.clientSecret]
    .map(encodeURIComponent)
    .join(":");
  return fetch(`${OAUTH}/${path}`, {
    method: "POST",
    headers: {
      authorization: `Basic ${btoa(credentials)}`,
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: new URLSearchParams(body).toString(),
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
}

/** revokeToken ends an access. It never throws, so it can't hide a setup's result. */
export async function revokeToken(
  config: OAuthConfig,
  token: string,
  report: AccessReport,
): Promise<void> {
  let reason = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await post(config, "revoke", { token }, 2_000);
      if (res.ok) return;
      reason = `status ${res.status}`;
    } catch (error) {
      reason = nameOf(error);
    }
  }
  mayRemain(report, "revoke", reason);
}

/** TokenAnswer is Cloudflare's answer to a code. */
type TokenAnswer = {
  access_token?: unknown;
  refresh_token?: unknown;
  scope?: unknown;
};

/**
 * Asks for an access. When the answer is lost, Cloudflare may have given one that
 * we can't revoke. Only names and numbers are logged: a parser's message can
 * repeat the answer.
 */
async function requestToken(
  config: OAuthConfig,
  body: Record<string, string>,
  report: AccessReport,
): Promise<TokenAnswer | null> {
  try {
    const res = await post(config, "token", body, 8_000);
    if (res.ok) {
      const answer = (await res.json()) as TokenAnswer | null;
      if (answer?.access_token) return answer;
    }
    if (res.ok || res.status >= 500) {
      mayRemain(report, "token", `status ${res.status}`);
    }
  } catch (error) {
    mayRemain(report, "token", nameOf(error));
  }
  return null;
}

/** exchangeCode turns the callback's code into an access, and checks its scopes. */
export async function exchangeCode(
  config: OAuthConfig,
  code: string,
  codeVerifier: string,
  report: AccessReport,
): Promise<CloudflareAccess> {
  const body = {
    grant_type: "authorization_code",
    code,
    redirect_uri: config.redirectUri,
    code_verifier: codeVerifier,
  };
  const answer = await requestToken(config, body, report);
  const token = answer?.access_token;
  if (typeof token !== "string") {
    throw new ConnectError("CLOUDFLARE_SIGN_IN_FAILED");
  }
  if (typeof answer?.refresh_token === "string") {
    await revokeToken(config, answer.refresh_token, report);
  }
  // Without a scope in the answer, all of them were granted (RFC 6749, 5.1).
  if (typeof answer?.scope !== "string") return { token, mayCreateIndex: true };
  const granted = new Set(answer.scope.split(/\s+/));
  if (!REQUIRED_SCOPES.every((scope) => granted.has(scope))) {
    await revokeToken(config, token, report);
    throw new ConnectError("CLOUDFLARE_PERMISSION_MISSING");
  }
  return { token, mayCreateIndex: granted.has(INDEX_SCOPE) };
}
