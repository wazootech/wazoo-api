import type { Context } from "hono";
import type { AppEnv } from "../../env";
import { adminAuditStatement } from "../../lib/audit";
import { db, id, type BatchStatement } from "../../lib/db";
import { respond } from "../../lib/http";
import {
  cappedEmail,
  isCapReached,
  newAccountCap,
} from "../../lib/new-account-cap";
import { SIGNUP_COUNTRIES } from "../../lib/signup-countries";

/** What a new account needs, as the caller sent it. */
export interface NewAccount {
  email: string;
  displayName?: string | null;
  ageConfirmed: unknown;
  country: unknown;
}

function refuse(c: Context<AppEnv>, code: string, message: string): Response {
  return respond(c, { error: { code, message } }, 400);
}

/**
 * createAccount is the only place an account is created, so the age and country
 * checks, the cap and the audit row hold on every sign-up path. What `also` returns is
 * written in the same transaction. Returns the new uid, or the refusal, in which
 * case nothing was written.
 */
export async function createAccount(
  c: Context<AppEnv>,
  { email, displayName = null, ageConfirmed, country }: NewAccount,
  also: (uid: string) => BatchStatement[] = () => [],
): Promise<string | Response> {
  if (ageConfirmed !== true) {
    return refuse(
      c,
      "AGE_GATE_REQUIRED",
      "You must confirm that you are at least 13 years old to create a Wazoo account.",
    );
  }
  const code = typeof country === "string" ? country.trim().toUpperCase() : "";
  if (!code) {
    return refuse(
      c,
      "COUNTRY_REQUIRED",
      "Choose your country to create a Wazoo account.",
    );
  }
  if (!SIGNUP_COUNTRIES.includes(code)) {
    return refuse(
      c,
      "COUNTRY_NOT_AVAILABLE",
      "Wazoo is not available in every country yet. See GET /v1/auth/countries.",
    );
  }

  const uid = id();
  const at = new Date().toISOString();
  const mail = cappedEmail(email, newAccountCap(c.env));
  const statements: BatchStatement[] = [
    {
      sql: `INSERT INTO users (uid, email, display_name, age_confirmed_at, country, country_given_at) VALUES (?, ${mail.sql}, ?, ?, ?, ?)`,
      args: [uid, ...mail.args, displayName, at, code, at],
    },
    adminAuditStatement(c, {
      action: "users.create",
      targetResourceName: `users/${uid}`,
    }),
    ...also(uid),
  ];
  try {
    await db(c.env).batch(statements);
  } catch (error) {
    if (!isCapReached(error)) throw error;
    console.warn("[sign-up] refused: no places left for new accounts");
    return refuse(c, "ALPHA_FULL", "The alpha is full for now.");
  }
  return uid;
}
