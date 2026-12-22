import { adminAuditStatement } from "../../lib/audit";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { AppEnv } from "../../env";
import { createToken, sha256Hex } from "../../lib/crypto";
import { db, id, type BatchStatement } from "../../lib/db";
import { requireAuth, requireScope, respond } from "../../lib/http";
import { SESSION_DEFAULT_SCOPES } from "../../lib/scopes";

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
    const email =
      typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const displayName =
      typeof body.displayName === "string" && body.displayName.trim()
        ? body.displayName.trim()
        : null;
    const ageConfirmed =
      typeof body.ageConfirmed === "boolean" ? body.ageConfirmed : false;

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

    const writes: BatchStatement[] = [];
    let userUid: string;
    if (existing) {
      userUid = existing.uid;
      if (displayName) {
        writes.push({
          sql: "UPDATE users SET display_name = ? WHERE uid = ?",
          args: [displayName, userUid],
        });
      }
    } else {
      if (!ageConfirmed) {
        return respond(
          c,
          {
            error: {
              code: "AGE_GATE_REQUIRED",
              message:
                "You must confirm that you are at least 13 years old to create a Wazoo account.",
            },
          },
          400,
        );
      }
      userUid = id();
      writes.push({
        sql: "INSERT INTO users (uid, email, display_name, age_confirmed_at) VALUES (?, ?, ?, ?)",
        args: [userUid, email, displayName, new Date().toISOString()],
      });
    }

    const token = createToken("wzp");
    const tokenId = id();
    const expiresAt = new Date(
      Date.now() + 30 * 24 * 60 * 60 * 1000,
    ).toISOString();
    await database.batch([
      ...writes,
      {
        sql: "INSERT INTO platform_api_tokens (uid, user_uid, name, token_hash, scope, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
        args: [
          tokenId,
          userUid,
          `console-session-${Date.now()}`,
          await sha256Hex(token),
          SESSION_DEFAULT_SCOPES,
          expiresAt,
        ],
      },
      adminAuditStatement(c, {
        action: "auth.workosSession",
        targetResourceName: `users/${userUid}`,
      }),
    ]);

    return respond(c, { token, expiresAt }, 201);
  });
}
