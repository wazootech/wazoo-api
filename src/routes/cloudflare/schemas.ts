import { z } from "@hono/zod-openapi";

/** CONNECTION_STATES are the states of a user's Cloudflare connection. */
export const CONNECTION_STATES = [
  "NOT_CONNECTED",
  "SETTING_UP",
  "SETUP_FAILED",
  "CONNECTED",
  "UNREACHABLE",
  "DATABASE_LOST",
  "DISCONNECTED",
] as const;

const ProblemSchema = z
  .object({ code: z.string(), message: z.string() })
  .openapi("CloudflareProblem");

const ResourcesSchema = z
  .object({
    databaseName: z.string().nullable(),
    workerName: z.string().nullable(),
    indexName: z.string().nullable(),
  })
  .openapi("CloudflareResources", {
    description:
      "What Wazoo created in the Cloudflare account. Wazoo never deletes it. Null means that it was not created.",
  });

/** CloudflareConnectionSchema is what a user sees of their connection. */
export const CloudflareConnectionSchema = z
  .object({
    state: z.enum(CONNECTION_STATES).openapi({
      description:
        "NOT_CONNECTED: never connected. SETTING_UP: a setup or update is running. SETUP_FAILED: a first setup stopped halfway; sign in again to continue it. CONNECTED: works. UNREACHABLE: connected, but the last check failed. DATABASE_LOST: the database was deleted in Cloudflare, and its worlds with it. DISCONNECTED: the user disconnected; connect the same Cloudflare account again, or another one if no worlds are stored in it.",
    }),
    problem: ProblemSchema.nullable().openapi({
      description:
        "Why the connection doesn't work, or why the last update failed. Null when all is well.",
    }),
    accountId: z.string().nullable(),
    accountName: z.string().nullable(),
    resources: ResourcesSchema.nullable(),
    worldCount: z.number().int().openapi({
      description: "How many worlds are stored in this connection's database.",
    }),
    searchByMeaning: z.boolean().openapi({
      description:
        "Whether a search index is connected. False when the user declined that permission.",
    }),
    updateAvailable: z.boolean(),
    databaseBytes: z.number().nullable(),
    connectTime: z.string().datetime().nullable(),
    disconnectTime: z.string().datetime().nullable(),
  })
  .openapi("CloudflareConnection");

/** CloudflareConnection is the JSON form of a connection. */
export type CloudflareConnection = z.infer<typeof CloudflareConnectionSchema>;

/** CloudflareConnectionResponseSchema wraps a connection. */
export const CloudflareConnectionResponseSchema = z.object({
  connection: CloudflareConnectionSchema,
});

/** StartSignInBodySchema is the body that starts a Cloudflare sign-in. */
export const StartSignInBodySchema = z
  .object({
    accountId: z
      .string()
      .regex(/^[0-9a-f]{32}$/)
      .optional()
      .openapi({
        description:
          "The Cloudflare account to use, when the user gave access to several (CLOUDFLARE_ACCOUNT_CHOICE_NEEDED).",
      }),
    replaceKey: z.boolean().optional().default(false).openapi({
      description: "Also replace the key that Wazoo uses for this connection.",
    }),
  })
  .strict()
  .openapi("StartCloudflareSignInRequest");

/** SignInSchema says where to send the user. */
export const SignInSchema = z
  .object({
    url: z.string().url().openapi({
      description: "Cloudflare's sign-in page. It works once.",
    }),
    expireTime: z.string().datetime(),
  })
  .openapi("CloudflareSignIn");

/** FinishSignInBodySchema is what Cloudflare added to the callback address. */
export const FinishSignInBodySchema = z
  .object({
    state: z.string().min(1).max(200),
    code: z.string().min(1).max(2000),
  })
  .strict()
  .openapi("FinishCloudflareSignInRequest");

/** StartEmptyBodySchema confirms that the lost worlds are given up. */
export const StartEmptyBodySchema = z
  .object({
    lostWorlds: z.number().int().min(0).openapi({
      description:
        "The `worldCount` that the user saw and confirmed. With another number nothing changes.",
    }),
  })
  .strict()
  .openapi("StartEmptyRequest");

/** CloudflareErrorSchema is an error, with the accounts to choose from. */
export const CloudflareErrorSchema = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
      accounts: z
        .array(z.object({ id: z.string(), name: z.string() }))
        .optional()
        .openapi({
          description: "Only with CLOUDFLARE_ACCOUNT_CHOICE_NEEDED.",
        }),
    }),
  })
  .openapi("CloudflareError");
