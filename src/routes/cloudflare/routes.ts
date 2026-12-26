import { createRoute } from "@hono/zod-openapi";
import { common, connection, failure, jsonBody, shared } from "./responses";
import { StartEmptyBodySchema } from "./bodies";

const PATH = "/v1/users/me/cloudflare";

export const getConnectionRoute = createRoute({
  ...common,
  method: "get",
  path: PATH,
  operationId: "getCloudflareConnection",
  summary: "Show the connected Cloudflare account",
  description:
    "Checks the connection each time. Without one, `state` is NOT_CONNECTED. When a check fails, this still returns 200 with the reason in `problem`: CLOUDFLARE_DAILY_LIMIT, CLOUDFLARE_ROWS_READ_LIMIT, CLOUDFLARE_ROWS_WRITTEN_LIMIT, CLOUDFLARE_DATABASE_FULL, CLOUDFLARE_STORAGE_FULL, CLOUDFLARE_WORKER_UNREACHABLE, CLOUDFLARE_WORKER_REFUSED, CLOUDFLARE_WORKER_OUTDATED, CLOUDFLARE_DATABASE_UNREACHABLE (the Worker answers, but its database does not: it was probably deleted), CLOUDFLARE_DATABASE_CHANGED, CLOUDFLARE_DATABASE_MISMATCH or CLOUDFLARE_CHECK_FAILED (any other reason). The first five are limits of the Cloudflare plan, and a new sign-in does not help with them. After a failed setup or update, `problem` has the code that it returned, or CLOUDFLARE_SETUP_INTERRUPTED when it was cut off. CLOUDFLARE_WORKER_UPDATING means that the worlds work, but the Worker from before an update still answered: call recheckCloudflareConnection after a few minutes.",
  "x-mint": { metadata: { title: "Get Cloudflare connection" } },
  responses: {
    200: connection,
    ...shared,
    502: failure("The worlds data API didn't answer (WORLDS_UNAVAILABLE)."),
  },
});

export const recheckRoute = createRoute({
  ...common,
  method: "post",
  path: `${PATH}/recheck`,
  operationId: "recheckCloudflareConnection",
  summary: "Try the connection again without a Cloudflare sign-in",
  description:
    "For a new Worker that didn't answer in time, an update that is not finished (CLOUDFLARE_WORKER_UPDATING, which stays in `problem` while the old Worker answers), a database that the user repaired (DATABASE_CHANGED), or a limit of the Cloudflare plan that is over. `oldWorkers` need a sign-in instead. Changes nothing in the Cloudflare account.",
  "x-mint": { metadata: { title: "Recheck Cloudflare connection" } },
  responses: {
    200: connection,
    ...shared,
    409: failure(
      "CLOUDFLARE_SIGN_IN_NEEDED (there is no Worker to check yet), CLOUDFLARE_DATABASE_LOST or CLOUDFLARE_SETUP_RUNNING.",
    ),
    502: failure(
      "The Worker or database can't be used (the codes of `problem`), or WORLDS_UNAVAILABLE.",
    ),
  },
});

export const startEmptyRoute = createRoute({
  ...common,
  method: "post",
  path: `${PATH}/start-empty`,
  operationId: "startEmptyCloudflareDatabase",
  summary: "Give up the worlds of a deleted database and start empty",
  description:
    "Only for the state DATABASE_LOST, after the user reconnected and explicitly confirmed it. Removes the lost worlds from the account for good and uses the new, empty database. A normal reconnect never does this. It can be repeated. When Wazoo could not remove all of them from its list, it still answers 200, with CLOUDFLARE_START_EMPTY_UNFINISHED in `problem`, and finishes by itself.",
  "x-mint": { metadata: { title: "Start empty after a lost database" } },
  request: { body: jsonBody(StartEmptyBodySchema) },
  responses: {
    200: connection,
    ...shared,
    409: failure(
      "CLOUDFLARE_DATABASE_NOT_LOST, CLOUDFLARE_LOOK_NEEDED (the last sign-in is over 15 minutes ago, failed or found the database or a copy: sign in again first), or CLOUDFLARE_LOST_WORLDS_CHANGED: show the new `worldCount` and ask again.",
    ),
    502: failure(
      "The Worker or database can't be used (the codes of `problem`), or WORLDS_UNAVAILABLE.",
    ),
  },
});

export const disconnectRoute = createRoute({
  ...common,
  method: "delete",
  path: PATH,
  operationId: "disconnectCloudflare",
  summary: "Disconnect the Cloudflare account",
  description:
    "Deletes Wazoo's key. Deletes nothing in the Cloudflare account: `resources` in the answer says what is left there. The worlds stay listed as disconnected until the same account is connected again. Safe to repeat.",
  "x-mint": { metadata: { title: "Disconnect Cloudflare" } },
  responses: {
    200: connection,
    ...shared,
    409: failure("A setup is still running (CLOUDFLARE_SETUP_RUNNING)."),
    502: failure("The worlds data API didn't answer (WORLDS_UNAVAILABLE)."),
  },
});

export * from "./sign-in-routes";
