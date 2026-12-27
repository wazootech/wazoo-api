export type Bindings = {
  DB: import("@cloudflare/workers-types").D1Database;
  /**
   * Deployment label: "prod", "preview" (PR previews, wrangler.preview.toml),
   * or "dev" / "test" locally. An unset or unknown value
   * is treated as deployed and trusts no preview origin (see lib/cors-origin.ts).
   */
  WAZOO_ENV?: string;
  API_BASE_URL?: string;
  WORLDS_API_URL: string;
  WORLDS_API_ADMIN_KEY: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_ID?: string;
  /** "true" lets people start a Pro checkout. Existing plans don't need it. */
  PRO_CHECKOUT_ENABLED?: string;
  /** Console origin Stripe returns the user to. Unset turns checkout off. */
  CONSOLE_URL?: string;
  RESEND_API_KEY?: string;
  OTP_FROM_ADDRESS?: string;
  /** Gets the database size alert. Unset turns the alert off. */
  ALERT_EMAIL?: string;
  WORKOS_API_KEY?: string;
  WORKOS_CLIENT_ID?: string;
  WAZOO_PLATFORM_ADMIN_TOKEN?: string;
  /** Worlds an account created since `WORLD_LIMIT_SINCE` can have (see lib/world-limit.ts). */
  NEW_ACCOUNT_MAX_WORLDS?: string;
  /** An ISO 8601 time. Accounts created before it can have 10 worlds. */
  WORLD_LIMIT_SINCE?: string;
  /** "true" lets users connect their own Cloudflare account. */
  CLOUDFLARE_CONNECT_ENABLED?: string;
  /** Who can connect before that: SHA-256 hashes of user IDs, in hex, with commas between. */
  CLOUDFLARE_CONNECT_USERS?: string;
  /** Our OAuth client at Cloudflare. */
  CLOUDFLARE_OAUTH_CLIENT_ID?: string;
  CLOUDFLARE_OAUTH_CLIENT_SECRET?: string;
  /** Daily D1 rows a user on each plan may write (see lib/plans.ts). */
  PLAN_FREE_DAILY_ROW_WRITES?: string;
  PLAN_PRO_DAILY_ROW_WRITES?: string;
};

export type AuthContext = {
  tokenId: string;
  userUid: string | null;
  scope: string;
  kind: "USER" | "ADMIN";
  expiresAt: string | null;
};

export function bindingsFromProcessEnv(): Bindings {
  const keys: (keyof Bindings)[] = [
    "DB",
    "WAZOO_ENV",
    "API_BASE_URL",
    "WORLDS_API_URL",
    "WORLDS_API_ADMIN_KEY",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "STRIPE_PRICE_ID",
    "PRO_CHECKOUT_ENABLED",
    "CONSOLE_URL",
    "RESEND_API_KEY",
    "OTP_FROM_ADDRESS",
    "ALERT_EMAIL",
    "WORKOS_API_KEY",
    "WORKOS_CLIENT_ID",
    "WAZOO_PLATFORM_ADMIN_TOKEN",
    "NEW_ACCOUNT_MAX_WORLDS",
    "WORLD_LIMIT_SINCE",
    "CLOUDFLARE_CONNECT_ENABLED",
    "CLOUDFLARE_CONNECT_USERS",
    "CLOUDFLARE_OAUTH_CLIENT_ID",
    "CLOUDFLARE_OAUTH_CLIENT_SECRET",
    "PLAN_FREE_DAILY_ROW_WRITES",
    "PLAN_PRO_DAILY_ROW_WRITES",
  ];
  const env: Record<string, string | undefined> = {};
  for (const key of keys) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env as unknown as Bindings;
}

export type AppEnv = {
  Bindings: Bindings;
  Variables: {
    auth: AuthContext;
  };
};
