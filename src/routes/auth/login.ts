import type { OpenAPIHono } from "@hono/zod-openapi";
import { WorkOS } from "@workos-inc/node";
import type { AppEnv } from "../../env";
import { rateLimit } from "../../lib/ratelimit";
import { emailRateLimit } from "../../lib/email-rate-limit";

export function registerLogin(app: OpenAPIHono<AppEnv>) {
  app.post("/v1/auth/login", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const email =
      typeof body.email === "string" ? body.email.trim().toLowerCase() : "";

    if (!email) {
      return c.json({ ok: true });
    }

    const ip =
      c.req.header("cf-connecting-ip") ??
      c.req.header("x-forwarded-for") ??
      "unknown";
    if (await rateLimit(c.env, `login:ip:${ip}`, 5, 60_000)) {
      return c.json({ ok: true });
    }

    // The same answer whether or not a code is sent, so this endpoint does not
    // tell anyone which emails are in use.
    if (await emailRateLimit(c.env, "login", email)) {
      return c.json({ ok: true });
    }

    const apiKey = c.env.WORKOS_API_KEY;
    if (!apiKey) {
      return c.json({ ok: true });
    }

    // Sent after the reply: how long WorkOS takes must not say whether the
    // email has an account.
    c.executionCtx.waitUntil(
      new WorkOS(apiKey).userManagement
        .createMagicAuth({ email })
        .catch(() => console.error("[login] could not send a sign-in code")),
    );

    return c.json({ ok: true });
  });
}
