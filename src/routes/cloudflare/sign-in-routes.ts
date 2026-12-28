import { createRoute } from "@hono/zod-openapi";
import { common, failure, jsonBody, shared } from "./responses";
import {
  FinishResponseSchema,
  FinishSignInBodySchema,
  SignInSchema,
  StartSignInBodySchema,
} from "./bodies";

const PATH = "/v1/users/me/cloudflare";

export const startSignInRoute = createRoute({
  ...common,
  method: "post",
  path: `${PATH}/sign-in`,
  operationId: "startCloudflareSignIn",
  summary: "Start a Cloudflare sign-in",
  description:
    "The one way to connect, continue a failed setup, update and reconnect: what happens depends on the connection. Send the user to `url`. Cloudflare returns them to the console, which calls finishCloudflareSignIn with the same session. If they decline, Cloudflare returns `error=access_denied` without a code, and there is nothing to finish. Before sending the user away, tell them that the access covers every Worker, database and search index in the account they choose, that Wazoo installs, updates or removes only its own, and that Wazoo ends the access when the setup ends.",
  "x-mint": { metadata: { title: "Start Cloudflare sign-in" } },
  request: { body: jsonBody(StartSignInBodySchema) },
  responses: {
    200: {
      description: "Where to send the user",
      content: { "application/json": { schema: SignInSchema } },
    },
    ...shared,
    409: failure("A setup is still running (CLOUDFLARE_SETUP_RUNNING)."),
    429: failure("Too many sign-ins (RESOURCE_EXHAUSTED)."),
  },
});

export const finishSignInRoute = createRoute({
  ...common,
  method: "post",
  path: `${PATH}/finish`,
  operationId: "finishCloudflareSignIn",
  summary: "Finish a Cloudflare sign-in and set up the connection",
  description:
    "Creates or updates the database, the search index if allowed, and the small Worker. This can take over a minute. The answer can also have the state DATABASE_CHANGED, `oldWorkers` that are left, or CLOUDFLARE_WORKER_UPDATING in `problem` when the Worker from before an update still answered after a minute. If the request is dropped, `getCloudflareConnection` says how it went: SETTING_UP lasts 2 minutes at most. After an answer was lost, it lasts that long even when the setup already failed. Wazoo's access to the Cloudflare account ends when the setup ends, also after an error; `accessNotice` says when that could not be confirmed. Any error can be tried again with a new sign-in, without duplicates, but a limit of the Cloudflare plan has to be over first.",
  "x-mint": { metadata: { title: "Finish Cloudflare sign-in" } },
  request: { body: jsonBody(FinishSignInBodySchema) },
  responses: {
    200: {
      description: "The connection",
      content: { "application/json": { schema: FinishResponseSchema } },
    },
    ...shared,
    400: failure(
      "The return is forged, expired, already used or from another session (CLOUDFLARE_SIGN_IN_INVALID).",
    ),
    409: failure(
      "The user has to act: CLOUDFLARE_ACCOUNT_CHOICE_NEEDED (choose one of `accounts` and sign in again), CLOUDFLARE_ACCOUNT_MISMATCH (worlds are stored in the account that was connected before, so only that one can be used), CLOUDFLARE_DISCONNECT_FIRST (another account is still connected), CLOUDFLARE_NO_ACCOUNT, CLOUDFLARE_PERMISSION_MISSING, CLOUDFLARE_SUBDOMAIN_MISSING (open Workers in the Cloudflare dashboard once), CLOUDFLARE_LIMIT_REACHED (the plan allows no more databases, indexes or Workers), CLOUDFLARE_NAME_TAKEN (something has our name that Wazoo does not recognize; it may hold worlds, so never advise deleting it), CLOUDFLARE_DATABASE_UNCLEAR (the original database is gone or empty, and only the copies in `databaseCopies` are there; never advise deleting one), CLOUDFLARE_TOO_MANY_DATABASES, CLOUDFLARE_DATABASE_LOST or CLOUDFLARE_SETUP_RUNNING.",
    ),
    502: failure(
      "CLOUDFLARE_SIGN_IN_FAILED, CLOUDFLARE_SETUP_FAILED, CLOUDFLARE_WORKER_UNREACHABLE (a new Worker can take a few minutes), CLOUDFLARE_WORKER_REFUSED, CLOUDFLARE_WORKER_OUTDATED, CLOUDFLARE_DAILY_LIMIT, CLOUDFLARE_ROWS_READ_LIMIT, CLOUDFLARE_ROWS_WRITTEN_LIMIT, CLOUDFLARE_DATABASE_FULL, CLOUDFLARE_STORAGE_FULL, CLOUDFLARE_DATABASE_MISMATCH or WORLDS_UNAVAILABLE.",
    ),
  },
});
