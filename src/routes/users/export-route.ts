import { createRoute, z } from "@hono/zod-openapi";
import { CloudflareConnectionSchema } from "../cloudflare/schemas";
import { StorageLocationSchema } from "../../lib/storage-location";
import { ErrorResponseSchema, UserSchema } from "../../lib/schemas";

export const exportRoute = createRoute({
  method: "get",
  path: "/v1/users/me/export",
  tags: ["Users"],
  operationId: "exportUserMe",
  summary: "Export the data Wazoo holds on the authenticated user",
  description:
    "`usageEvents` has the recorded events, and what the worlds data API counted for all worlds together in the last 400 days: one entry per UTC day for each of REQUESTS, SPARQL_RUNS, QUADS_IMPORTED and QUADS_EXPORTED that isn't zero, with the start of the day as `createTime`.",
  "x-mint": { metadata: { title: "Export user data" } },
  security: [{ bearerPlatformToken: [] }],
  responses: {
    200: {
      description: "User data export",
      content: {
        "application/json": {
          schema: z.object({
            // Spelled out, not extended: the breaking-change check can't see
            // the User fields through the allOf that extend() writes.
            user: z.object({
              ...UserSchema.shape,
              country: z.string().nullable(),
              countryGivenAt: z.string().nullable(),
              ageConfirmedAt: z.string().nullable(),
              plan: z.string(),
              stripeCustomerId: z.string().nullable(),
              stripeSubscriptionId: z.string().nullable(),
            }),
            cloudflareConnection: CloudflareConnectionSchema.nullable().openapi(
              { description: "Null when there never was one." },
            ),
            cloudflareResources: z
              .array(
                z.object({
                  accountId: z.string(),
                  databaseId: z.string().nullable(),
                  workerAddress: z.string().nullable(),
                }),
              )
              .openapi({
                description:
                  "The database and the Worker's address that Wazoo stored for each Cloudflare account that was ever connected.",
              }),
            cloudflareDatabaseCopies: z
              .array(z.object({ id: z.string(), name: z.string() }))
              .openapi({
                description:
                  "Copies of the Wazoo database that Wazoo stored after a sign-in at Cloudflare found them while the original was gone or empty. Empty when none are stored.",
              }),
            worlds: z.array(
              z.object({
                id: z.string(),
                displayName: z.string(),
                state: z.string(),
                storageLocation: StorageLocationSchema.openapi({
                  description:
                    "Where the world's data is stored: `WAZOO` for our storage, `CLOUDFLARE` for the user's own Cloudflare account.",
                }),
                createTime: z.string().optional(),
                deleteTime: z.string().nullable().optional(),
              }),
            ),
            apiTokens: z.array(
              z.object({
                uid: z.string(),
                name: z.string(),
                scope: z.string(),
                createTime: z.string().optional(),
              }),
            ),
            usageEvents: z.array(
              z.object({
                metric: z.string(),
                quantity: z.number(),
                unit: z.string(),
                createTime: z.string(),
              }),
            ),
          }),
        },
      },
    },
    401: {
      description: "Not authenticated as a user",
      content: {
        "application/json": {
          schema: z.object({
            error: z.object({ code: z.string(), message: z.string() }),
          }),
        },
      },
    },
    502: {
      description:
        "The worlds data API didn't say how much was used (USAGE_UNAVAILABLE), or about the Cloudflare connection (WORLDS_UNAVAILABLE), so there is no export. Try again.",
      content: { "application/json": { schema: ErrorResponseSchema } },
    },
  },
});
