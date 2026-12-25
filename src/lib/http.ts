import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";
import { sha256Hex } from "./crypto";
import type { Context, Next } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppEnv } from "../env";
import { db, userByIdentifier } from "./db";
import { ENV_ADMIN_TOKEN_SCOPES } from "./scopes";

export function respond(
  c: Context<AppEnv>,
  data: unknown,
  status?: ContentfulStatusCode,
) {
  // The `any` return is load-bearing: OpenAPI route handlers are typed against
  // each route's response union, and several also return raw `Response`s.
  // `any` absorbs both; narrowing it means typing every handler's responses.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return c.json(data, status as ContentfulStatusCode) as any;
}

export function ok(
  c: Context<AppEnv>,
  data: unknown,
  status: ContentfulStatusCode = 200,
) {
  return respond(c, { data }, status);
}

export function created(c: Context<AppEnv>, data: unknown) {
  return ok(c, data, 201);
}

export { notFound, errorHandler } from "./http-errors";

export async function requireAuth(c: Context<AppEnv>, next: Next) {
  const header = c.req.header("authorization") ?? "";
  const [scheme, token] = header.split(" ");
  if (scheme !== "Bearer" || !token?.startsWith("wzp_")) {
    throw new HTTPException(401, { message: "Missing platform API token" });
  }

  const envAdminToken = c.env.WAZOO_PLATFORM_ADMIN_TOKEN;
  const hash = await sha256Hex(token);
  if (
    envAdminToken &&
    timingSafeEqual(
      Buffer.from(hash),
      Buffer.from(await sha256Hex(envAdminToken)),
    )
  ) {
    c.set("auth", {
      tokenId: "env_admin",
      userUid: null,
      scope: ENV_ADMIN_TOKEN_SCOPES,
      kind: "ADMIN",
      expiresAt: null,
    });
    return await next();
  }

  const database = db(c.env);
  const row = await database
    .prepare(
      "SELECT uid, user_uid, scope, kind, expires_at FROM platform_api_tokens WHERE token_hash = ? AND (expires_at IS NULL OR expires_at > ?)",
    )
    .bind(hash, new Date().toISOString())
    .first<{
      uid: string;
      user_uid: string | null;
      scope: string;
      kind: "USER" | "ADMIN" | null;
      expires_at: string | null;
    }>();

  if (!row) {
    throw new HTTPException(401, { message: "Invalid platform API token" });
  }

  c.set("auth", {
    tokenId: row.uid,
    userUid: row.user_uid,
    scope: row.scope,
    kind: row.kind ?? "USER",
    expiresAt: row.expires_at,
  });
  c.executionCtx.waitUntil(
    database
      .prepare("UPDATE platform_api_tokens SET last_used_at = ? WHERE uid = ?")
      .bind(new Date().toISOString(), row.uid)
      .run(),
  );
  await next();
}

export function requireUserAccess(c: Context<AppEnv>, userUid: string) {
  const auth = c.get("auth");
  if (isAdmin(c)) return;
  if (auth.kind === "ADMIN") {
    throw new HTTPException(403, { message: "Invalid admin token shape" });
  }
  if (auth.userUid !== userUid) {
    throw new HTTPException(403, {
      message: "Token cannot access this user",
    });
  }
}

export function isAdmin(c: Context<AppEnv>): boolean {
  const auth = c.get("auth");
  return (
    auth.kind === "ADMIN" &&
    auth.scope.split(/\s+/).includes("admin") &&
    auth.userUid === null
  );
}

export function requireScope(c: Context<AppEnv>, scope: string) {
  if (scope === "admin") {
    if (!isAdmin(c))
      throw new HTTPException(403, {
        message: "Missing required scope: admin",
      });
    return;
  }
  const scopes = new Set(c.get("auth").scope.split(/\s+/).filter(Boolean));
  if (!scopes.has(scope) && !isAdmin(c)) {
    throw new HTTPException(403, {
      message: `Missing required scope: ${scope}`,
    });
  }
}

export async function resolveUser(c: Context<AppEnv>, identifier?: string) {
  const auth = c.get("auth");
  const user = auth.userUid
    ? await userByIdentifier(db(c.env), auth.userUid)
    : identifier
      ? await userByIdentifier(db(c.env), identifier)
      : null;
  if (!user) {
    throw new HTTPException(404, { message: "User not found" });
  }
  requireUserAccess(c, user.uid);
  return user;
}
