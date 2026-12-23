import type { Bindings } from "../../env";
import { sha256Hex } from "../crypto";
import { db, now } from "../db";
import { ConnectError } from "./errors";
import { authorizeUrl, type OAuthConfig } from "./oauth";

const SIGN_IN_MS = 10 * 60 * 1000;

/** Caller is the user and the session that a sign-in belongs to. */
export type Caller = { userUid: string; tokenId: string };

/** SignInChoice is what the user chose before leaving for Cloudflare. */
export type SignInChoice = { accountId: string | null; replaceKey: boolean };

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

/** isTableMissing says whether the migration has not run yet. */
export const isTableMissing = (error: unknown): boolean =>
  /no such table/i.test(String(error));

const randomText = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));

/**
 * startSignIn records one sign-in, in place of an earlier one, and returns its
 * page. It returns null when the migration has not run.
 */
export async function startSignIn(
  env: Bindings,
  config: OAuthConfig,
  caller: Caller,
  choice: SignInChoice,
): Promise<{ url: string; expireTime: string } | null> {
  const state = randomText();
  const codeVerifier = randomText();
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(codeVerifier),
  );
  const expireTime = new Date(Date.now() + SIGN_IN_MS).toISOString();
  try {
    await db(env).batch([
      {
        sql: "DELETE FROM cloudflare_sign_ins WHERE user_uid = ? OR expire_time <= ?",
        args: [caller.userUid, now()],
      },
      {
        sql: "INSERT INTO cloudflare_sign_ins (state_hash, user_uid, token_uid, code_verifier, account_id, replace_key, expire_time) VALUES (?, ?, ?, ?, ?, ?, ?)",
        args: [
          await sha256Hex(state),
          caller.userUid,
          caller.tokenId,
          codeVerifier,
          choice.accountId,
          choice.replaceKey ? 1 : 0,
          expireTime,
        ],
      },
    ]);
  } catch (error) {
    if (isTableMissing(error)) return null;
    throw error;
  }
  const challenge = base64Url(new Uint8Array(digest));
  return { url: authorizeUrl(config, state, challenge), expireTime };
}

/**
 * takeSignIn uses up the sign-in with this state. Only the session that started
 * it can, once, and before it expires.
 */
export async function takeSignIn(
  env: Bindings,
  caller: Caller,
  state: string,
): Promise<SignInChoice & { codeVerifier: string }> {
  const row = await db(env)
    .prepare(
      "DELETE FROM cloudflare_sign_ins WHERE state_hash = ? AND user_uid = ? AND token_uid = ? AND expire_time > ? RETURNING code_verifier, account_id, replace_key",
    )
    .bind(await sha256Hex(state), caller.userUid, caller.tokenId, now())
    .first<{
      code_verifier: string;
      account_id: string | null;
      replace_key: number;
    }>();
  if (!row) throw new ConnectError("CLOUDFLARE_SIGN_IN_INVALID");
  return {
    codeVerifier: row.code_verifier,
    accountId: row.account_id,
    replaceKey: row.replace_key === 1,
  };
}
