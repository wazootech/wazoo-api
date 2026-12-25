import { confirmActiveGrant } from "../../lib/world-key-revocation";
import { type OpenAPIHono, z } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../../env";
import { requireScope, respond } from "../../lib/http";
import {
  createApiKey,
  deleteApiKey,
  listApiKeys,
} from "@wazootech/worlds-client";
import { worldsAdminClient, worldsApiError } from "../../lib/worlds-client";
import {
  WORLD_TOKEN_MAX_TTL_SECONDS,
  WORLD_TOKEN_SCOPES,
} from "../../lib/world-token-policy";
import {
  createTokenRoute,
  deleteTokenRoute,
  listTokensRoute,
} from "./token-routes";
import { currentUser, notFound, worldForUser } from "./shared";

export function registerWorldTokenRoutes(app: OpenAPIHono<AppEnv>) {
  app.openapi(listTokensRoute, async (c) => {
    requireScope(c, "worlds.read");
    const query = c.req.valid("query");
    const user = await currentUser(c, query.email, query.email);
    const existing = await worldForUser(c, user.uid, c.req.param("worldId"));
    if (!existing) return notFound(c);
    const res = await listApiKeys({
      client: worldsAdminClient(c.env),
      query: { namespace: user.uid },
    });
    if (res.error)
      throw new HTTPException(502, { message: worldsApiError(res) });
    return respond(c, {
      tokens: (res.data?.keys ?? []).filter(
        (key) => key.worldId === existing.world_id,
      ),
    });
  });

  app.openapi(createTokenRoute, async (c) => {
    requireScope(c, "worlds.write");
    const query = c.req.valid("query");
    const user = await currentUser(c, query.email, query.email);
    const existing = await worldForUser(c, user.uid, c.req.param("worldId"));
    if (!existing) return notFound(c);
    if (existing.state !== "active") {
      throw new HTTPException(409, {
        message: "Tokens can only be issued for an active World",
      });
    }
    const body = c.req.valid("json");
    const scopes: (typeof WORLD_TOKEN_SCOPES)[number][] = body.scopes ?? [
      "data:read",
      "data:write",
    ];
    if (scopes.includes("data:read")) requireScope(c, "worlds.read");
    const ttlSeconds = body.ttlSeconds ?? WORLD_TOKEN_MAX_TTL_SECONDS;
    const grant = {
      namespace: user.uid,
      worldId: existing.world_id,
      name: body.name ?? "",
      scopes,
      ttlSeconds,
    };
    const client = worldsAdminClient(c.env);
    const res = await createApiKey({ client, body: grant });
    if (res.error || !res.data) {
      throw new HTTPException(502, { message: worldsApiError(res) });
    }
    const token = res.data;
    await confirmActiveGrant(c.env, user.uid, existing.world_id, token.uid);
    const expiresAt = z.iso
      .datetime()
      .safeParse("expiresAt" in token ? token.expiresAt : undefined);
    // The issuer may read the clock separately for creation and expiry.
    const expectedExpiry = Date.parse(token.createTime) + ttlSeconds * 1000;
    const confirmed =
      expiresAt.success &&
      Math.abs(Date.parse(expiresAt.data) - expectedExpiry) <= 1000;
    if (!confirmed) {
      const revoked = await deleteApiKey({
        client,
        path: { keyId: token.uid },
      });
      if (revoked.error && revoked.response?.status !== 404) {
        console.error(
          "Failed to revoke a World key with an unconfirmed expiry",
          { keyUid: token.uid },
        );
      }
      throw new HTTPException(502, {
        message: "Worlds API did not confirm the requested token lifetime",
      });
    }
    return respond(
      c,
      { token: { ...token, scopes, expiresAt: expiresAt.data } },
      201,
    );
  });

  app.openapi(deleteTokenRoute, async (c) => {
    requireScope(c, "worlds.write");
    const query = c.req.valid("query");
    const user = await currentUser(c, query.email, query.email);
    const existing = await worldForUser(c, user.uid, c.req.param("worldId"));
    if (!existing) return notFound(c);
    // Bind the key to the caller's namespace and the path world before the
    // admin-credentialed revoke (memory#69). Not-owned looks like not-found.
    const owned = await listApiKeys({
      client: worldsAdminClient(c.env),
      query: { namespace: user.uid },
    });
    if (owned.error)
      throw new HTTPException(502, { message: worldsApiError(owned) });
    const tokenUid = c.req.param("tokenUid");
    const match = (owned.data?.keys ?? []).find(
      (key) =>
        key.uid === tokenUid &&
        key.namespace === user.uid &&
        key.worldId === existing.world_id,
    );
    if (!match) return notFound(c);
    const res = await deleteApiKey({
      client: worldsAdminClient(c.env),
      path: { keyId: match.uid },
    });
    if (res.error && res.response?.status !== 404)
      throw new HTTPException(502, { message: worldsApiError(res) });
    return c.body(null, 204);
  });
}
