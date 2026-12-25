import type { Context } from "hono";
import { WorkOS } from "@workos-inc/node";
import type { AppEnv } from "../../env";
import { db } from "../../lib/db";
import { respond } from "../../lib/http";
import { createAccount, type NewAccount } from "./new-account";

/** Redeems the magic-auth code; returns an error Response, or null on success. */
export async function redeemCode(
  c: Context<AppEnv>,
  apiKey: string,
  clientId: string,
  email: string,
  code: string,
): Promise<Response | null> {
  const workos = new WorkOS(apiKey);
  try {
    await workos.userManagement.authenticateWithMagicAuth({
      clientId,
      code,
      email,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("invalid")) {
      return respond(
        c,
        {
          error: {
            code: "INVALID_CODE",
            message: "Invalid verification code.",
          },
        },
        400,
      );
    }
    if (message.includes("expired")) {
      return respond(
        c,
        {
          error: {
            code: "EXPIRED",
            message: "Verification code has expired.",
          },
        },
        400,
      );
    }
    return respond(
      c,
      {
        error: { code: "AUTH_ERROR", message: "Authentication failed." },
      },
      401,
    );
  }

  return null;
}

/** Returns the user uid, or an error Response when a new account is refused. */
export async function findOrCreateUser(
  c: Context<AppEnv>,
  account: NewAccount,
): Promise<string | Response> {
  const existing = await db(c.env)
    .prepare("SELECT uid FROM users WHERE email = ?")
    .bind(account.email)
    .first<{ uid: string }>();
  return existing?.uid ?? createAccount(c, account);
}
