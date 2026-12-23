import { z } from "@hono/zod-openapi";

/** CONNECTION_STATES are the states of a user's Cloudflare connection. */
export const CONNECTION_STATES = [
  "NOT_CONNECTED",
  "SETTING_UP",
  "SETUP_FAILED",
  "CONNECTED",
  "UNREACHABLE",
  "DATABASE_LOST",
  "DATABASE_CHANGED",
  "DISCONNECTED",
] as const;

/** DatabaseCopiesSchema names copies of the connection's database. */
export const DatabaseCopiesSchema = z
  .array(z.object({ id: z.string(), name: z.string() }))
  .optional()
  .openapi({
    description:
      "Only with CLOUDFLARE_DATABASE_UNCLEAR: copies of the Wazoo database that the last sign-in found in the Cloudflare account, while the original was gone or empty. Wazoo does not use them. The database with the ID that Wazoo knows is never in this list; that ID is `databaseId` in the connection's `resources`. Don't tell the user to delete a copy: it may be all that is left of their worlds.",
  });

const ProblemSchema = z
  .object({
    code: z.string(),
    message: z.string(),
    databaseCopies: DatabaseCopiesSchema,
  })
  .openapi("CloudflareProblem");

const ResourcesSchema = z
  .object({
    databaseId: z.string().nullable().openapi({
      description:
        "The ID that Cloudflare needs to restore the database after it was deleted. While the database is lost, this is the lost one, not a newer empty one.",
    }),
    databaseName: z.string().nullable(),
    unusedDatabaseNames: z.array(z.string()).openapi({
      description:
        "Empty databases that Wazoo made while the real one was deleted. They never had a world, and the user can delete them.",
    }),
    workerNames: z.array(z.string()),
    indexName: z.string().nullable(),
  })
  .openapi("CloudflareResources", {
    description:
      "What Wazoo created in the Cloudflare account. Wazoo only ever deletes the Worker of a replaced key. Null means that it was not created.",
  });

const EarlierAccountSchema = z
  .object({
    accountId: z.string(),
    accountName: z.string(),
    resources: ResourcesSchema,
  })
  .openapi("EarlierCloudflareAccount");

/** CloudflareConnectionSchema is what a user sees of their connection. */
export const CloudflareConnectionSchema = z
  .object({
    state: z.enum(CONNECTION_STATES).openapi({
      description:
        "NOT_CONNECTED: never connected. SETTING_UP: a setup or update is running. SETUP_FAILED: a first setup stopped halfway; sign in again to continue it. When `problem` is a limit of the Cloudflare plan, call recheckCloudflareConnection once the limit is over instead. CONNECTED: works. UNREACHABLE: connected, but the last check failed. DATABASE_LOST: the database was deleted or emptied in Cloudflare. The user can restore it there under any name, a deleted one within 7 days, and connect again, or give up its worlds with startEmptyCloudflareDatabase. DATABASE_CHANGED: the database has something that Wazoo did not create, so its worlds are not read or written until the user removes `databaseObjects` or restores the database, and recheckCloudflareConnection succeeds. DISCONNECTED: the user disconnected; connect the same Cloudflare account again, or another one if no worlds are stored in it.",
    }),
    problem: ProblemSchema.nullable().openapi({
      description:
        "Why the connection doesn't work, or why the last update failed. Null when all is well.",
    }),
    accountId: z.string().nullable(),
    accountName: z.string().nullable(),
    resources: ResourcesSchema.nullable(),
    earlierAccounts: z.array(EarlierAccountSchema).openapi({
      description:
        "Other Cloudflare accounts that were used before and still have something that Wazoo created.",
    }),
    worldCount: z.number().int().openapi({
      description:
        "How many worlds are stored in this connection's database, without the deleted ones.",
    }),
    databaseObjects: z.array(z.string()).openapi({
      description:
        "What Wazoo did not create in the database. Only with DATABASE_CHANGED, otherwise empty.",
    }),
    oldWorkers: z.array(z.string()).openapi({
      description:
        "Workers of a replaced key that are not known to be deleted. While there are any, the replacement is unfinished and the old key may still work. A new sign-in deletes them, except one that lost the tag Wazoo gave it: the user has to delete that one in Cloudflare. One that the user deleted stays here until the next sign-in.",
    }),
    searchByMeaning: z.boolean().openapi({
      description:
        "Whether a search index is connected. False when the user declined that permission.",
    }),
    updateAvailable: z.boolean(),
    databaseBytes: z.number().nullable(),
    connectTime: z.string().datetime().nullable(),
    disconnectTime: z.string().datetime().nullable(),
    accessUnconfirmedTime: z.string().datetime().nullable().openapi({
      description:
        "When the user last signed in to Cloudflare without Wazoo being able to confirm that its access ended. The user can end it in Cloudflare, under Connected Applications. Null when every access ended, during the first minute, and after 30 days. Wazoo can't see whether the user ended it.",
    }),
  })
  .openapi("CloudflareConnection");

/** CloudflareConnection is the JSON form of a connection. */
export type CloudflareConnection = z.infer<typeof CloudflareConnectionSchema>;

/** CloudflareConnectionResponseSchema wraps a connection. */
export const CloudflareConnectionResponseSchema = z.object({
  connection: CloudflareConnectionSchema,
});
