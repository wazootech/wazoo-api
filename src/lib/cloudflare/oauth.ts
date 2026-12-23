import type { Bindings } from "../../env";

/** OAUTH is where Cloudflare handles sign-ins. */
export const OAUTH = "https://dash.cloudflare.com/oauth2";
/** REQUIRED_SCOPES are what a setup needs. */
export const REQUIRED_SCOPES = ["d1.write", "workers-scripts.write"];
/** INDEX_SCOPE lets us create the search index. The user can decline it. */
export const INDEX_SCOPE = "vectorize.write";

/** OAuthConfig is our OAuth client at Cloudflare. */
export type OAuthConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
};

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
