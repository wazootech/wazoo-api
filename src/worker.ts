import type { Bindings } from "./env";
import app from "./index";
import { alertOnDatabaseSize } from "./lib/size-alert";

/** The Worker: the API, and an hourly check of the shared database's size. */
export default {
  fetch: app.fetch,
  scheduled: (_event: unknown, env: Bindings) => alertOnDatabaseSize(env),
};
