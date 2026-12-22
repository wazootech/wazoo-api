import { adminAuditStatement } from "../../lib/audit";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../env";
import { createToken, sha256Hex } from "../../lib/crypto";
import { db, id, type BatchStatement } from "../../lib/db";
import { readEmail } from "../../lib/email-address";
import { requireAuth, requireScope, respond } from "../../lib/http";
import { SESSION_DEFAULT_SCOPES } from "../../lib/scopes";
import { createAccount } from "./new-account";

/** Retired path for `POST /v1/auth/workos`; clients already in prod still call it. */
export const LEGACY_WORKOS_SESSION_PATH = "/v1/auth/workos-session";

export function registerWorkos(app: OpenAPIHono<AppEnv>) {
  // 308 keeps the method and body, so a POST follows the redirect intact.
  app.post(LEGACY_WORKOS_SESSION_PATH, (c) =>
    c.redirect("/v1/auth/workos", 308),
  );

  app.post("/v1/auth/workos", async (c) => {
    await requireAuth(c, async () => {});
    requireScope(c, "admin");

    const body = await c.req.json().catch(() => ({}));
    const email = readEmail(body.email);
    const displayName =
      typeof body.displayName === "string" && body.displayName.trim()
        ? body.displayName.trim()
        : null;

    if (!email) {
      return respond(
        c,
        {
          error: {
            code: "INVALID_ARGUMENT",
            message: "email is required",
          },
        },
        400,
      );
    }

    const database = db(c.env);
    const existing = await database
      .prepare("SELECT uid FROM users WHERE email = ?")
      .bind(email)
      .first<{ uid: string }>();

    const token = createToken("wzp");
    const tokenHash = await sha256Hex(token);
    const expiresAt = new Date(
      Date.now() + 30 * 24 * 60 * 60 * 1000,
    ).toISOString();
    const session = (userUid: string): BatchStatement[] => [
      {
        sql: "INSERT INTO platform_api_tokens (uid, user_uid, name, token_hash, scope, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
        args: [
          id(),
          userUid,
          `console-session-${Date.now()}`,
          tokenHash,
          SESSION_DEFAULT_SCOPES,
          expiresAt,
        ],
      },
      adminAuditStatement(c, {
        action: "auth.workosSession",
        targetResourceName: `users/${userUid}`,
      }),
    ];

    if (existing) {
      const rename: BatchStatement = {
        sql: "UPDATE users SET display_name = ? WHERE uid = ?",
        args: [displayName, existing.uid],
      };
      await database.batch([
        ...(displayName ? [rename] : []),
        ...session(existing.uid),
      ]);
    } else {
      const created = await createAccount(
        c,
        {
          email,
          displayName,
          ageConfirmed: body.ageConfirmed,
          country: body.country,
        },
        session,
      );
      if (created instanceof Response) return created;
    }

    return respond(c, { token, expiresAt }, 201);
  });
}
