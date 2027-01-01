import type { Bindings } from "../env";
import { db, now } from "./db";
import { ERASE_NAME } from "./deleted-worlds";

/**
 * NAMES_KEPT_BEFORE leaves the worlds alone whose restore time ended before this
 * job came. Erasing their names too is a decision of its own. It does not hold for
 * ERASE_NAME: worlds-api may tell us only later that such a time was earlier.
 */
export const NAMES_KEPT_BEFORE = "2027-01-01T00:00:00.000Z";

/**
 * cleanUpPrivateData deletes the names of worlds that can't be restored any
 * more, for which their ID takes its place.
 */
export async function cleanUpPrivateData(env: Bindings): Promise<void> {
  await db(env)
    .prepare(
      "UPDATE worlds SET display_name = world_id WHERE state = 'deleted' AND (expire_time >= ? OR purge_status = ?) AND expire_time <= ? AND display_name != world_id",
    )
    .bind(NAMES_KEPT_BEFORE, ERASE_NAME, now())
    .run();
}
