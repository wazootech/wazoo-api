import { z } from "@hono/zod-openapi";
import { CloudflareConnectionSchema, DatabaseCopiesSchema } from "./schemas";

const ACCESS_NOTICE =
  "Show this text to the user. It is there only when Wazoo could not confirm that its access to the Cloudflare account ended, and says where to remove it.";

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
      description:
        "Also replace the key and the address that Wazoo uses, for example after one of them leaked. This deletes the old Worker.",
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

/** FinishResponseSchema is the connection after a sign-in. */
export const FinishResponseSchema = z
  .object({
    connection: CloudflareConnectionSchema,
    accessNotice: z.string().nullable().openapi({ description: ACCESS_NOTICE }),
    databaseRestored: z.boolean().openapi({
      description:
        "Whether Wazoo found the deleted database again and uses it, with its worlds, instead of a newer empty one. Tell the user.",
    }),
  })
  .openapi("FinishedCloudflareSignIn");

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
      databaseCopies: DatabaseCopiesSchema,
      accessNotice: z.string().optional().openapi({
        description: ACCESS_NOTICE,
      }),
    }),
  })
  .openapi("CloudflareError");
