import type { Bindings } from "../../env";
import { sha256Hex } from "../crypto";

/** OAUTH is where Cloudflare handles sign-ins. */
export const OAUTH = "https://dash.cloudflare.com/oauth2";
/**
 * SCOPES are the permissions we ask for. Each covers the whole chosen account.
 * Our OAuth client at Cloudflare must allow the same ones.
 */
export const SCOPES = {
  database: "d1.write",
  /** Cloudflare's form has no "write". "Edit" can't create or delete a Worker. */
  workers: "workers-scripts.admin",
  /** For the search index. The user can decline it. */
  index: "vectorize.write",
};

/** OAuthConfig is our OAuth client at Cloudflare. */
export type OAuthConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
};

/** isOnFor says whether connecting is turned on for everyone, or for this user. */
async function isOnFor(env: Bindings, userUid: string): Promise<boolean> {
  if (env.CLOUDFLARE_CONNECT_ENABLED === "true") return true;
  const users = env.CLOUDFLARE_CONNECT_USERS?.split(",") ?? [];
  if (users.length === 0) return false;
  const user = await sha256Hex(userUid);
  return users.some((one) => one.trim().toLowerCase() === user);
}

/** oauthConfig returns our OAuth client, or null when connecting is not turned on for the user. */
export async function oauthConfig(
  env: Bindings,
  userUid: string,
): Promise<OAuthConfig | null> {
  if (!(await isOnFor(env, userUid))) return null;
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
    scope: Object.values(SCOPES).join(" "),
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });
  return `${OAUTH}/auth?${query}`;
}
