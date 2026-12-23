import { cloudflareApi, type CloudflareApi } from "./api";
import type { OAuthConfig } from "./oauth";
import { exchangeCode, revokeToken, type AccessReport } from "./tokens";

/**
 * ACCESS limits how long we use the user's access. A Worker keeps running for
 * about 30 seconds after its request is dropped, and must still revoke it then.
 */
export const ACCESS = { maxMs: 18_000 };

/** Access is what the work may do with the user's sign-in, and until when. */
export type Access = {
  api: CloudflareApi;
  mayCreateIndex: boolean;
  /** Pass it to every other call too, so that nothing goes on after the end. */
  deadline: AbortSignal;
};

/** withCloudflareAccess does `work` with the user's sign-in, then always revokes it. */
export async function withCloudflareAccess<T>(
  config: OAuthConfig,
  signIn: { code: string; codeVerifier: string },
  report: AccessReport,
  work: (access: Access) => Promise<T>,
): Promise<T> {
  const { code, codeVerifier } = signIn;
  // Starts here, so that a slow sign-in takes from the same time.
  const deadline = AbortSignal.timeout(ACCESS.maxMs);
  const late = new Promise<never>((_, reject) => {
    deadline.addEventListener("abort", () => reject(new Error("too slow")));
  });
  late.catch(() => {});
  const { token, mayCreateIndex } = await exchangeCode(
    config,
    code,
    codeVerifier,
    report,
  );
  try {
    const api = cloudflareApi(token, deadline);
    return await Promise.race([work({ api, mayCreateIndex, deadline }), late]);
  } finally {
    await revokeToken(config, token, report);
  }
}
