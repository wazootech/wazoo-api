import { cloudflareApi, type CloudflareApi } from "./api";
import type { OAuthConfig } from "./oauth";
import { exchangeCode, revokeToken, type AccessReport } from "./tokens";

/**
 * A Worker keeps running for about 30 seconds after its request is dropped. The
 * work with the user's access ends well before that, to leave time to revoke it.
 */
const ACCESS_MS = 18_000;

/** withCloudflareAccess does `work` with the user's sign-in, then always revokes it. */
export async function withCloudflareAccess<T>(
  config: OAuthConfig,
  signIn: { code: string; codeVerifier: string },
  report: AccessReport,
  work: (api: CloudflareApi, mayCreateIndex: boolean) => Promise<T>,
): Promise<T> {
  const { code, codeVerifier } = signIn;
  // Starts here, so that a slow sign-in takes from the same time.
  const deadline = AbortSignal.timeout(ACCESS_MS);
  const access = await exchangeCode(config, code, codeVerifier, report);
  try {
    const api = cloudflareApi(access.token, deadline);
    return await work(api, access.mayCreateIndex);
  } finally {
    await revokeToken(config, access.token, report);
  }
}
