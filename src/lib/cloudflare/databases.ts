import { now } from "../db";
import {
  findHolder,
  listAll,
  pathOf,
  storageOf,
  type Listed,
} from "./find-database";
import type { Place } from "./resources";
import { databaseIn, lostIn, type ResourcesRow, type Database } from "./store";

/** What we record about the databases of a connection. */
type Progress = Pick<
  ResourcesRow,
  | "database_id"
  | "database_name"
  | "lost_database"
  | "unused_databases"
  | "database_look_time"
>;

/** Chosen is the database to use. */
export type Chosen = {
  id: string;
  /** It surely has the connection's worlds, because it holds their storage ID. */
  holdsStorage: boolean;
  /** The user restored it, and until now we used a newer one. */
  restored: boolean;
  /** We found it again before, and now it is empty. */
  emptied: boolean;
};

/**
 * ensureDatabase returns the connection's database, and creates one when there is
 * none. The storage ID decides, not the name: a user can restore a deleted one
 * under any name, also after we made a new one. Each has a name of its own, so
 * that the new one is never in the way.
 */
export async function ensureDatabase(
  place: Place,
  progress: Progress,
  save: (values: Progress) => Promise<void>,
): Promise<Chosen> {
  const used = databaseIn(progress);
  const lost = lostIn(progress, place.storageId);
  const asLost = (one: Database | null) =>
    one && JSON.stringify({ ...one, storageId: place.storageId });
  const unused = JSON.parse(progress.unused_databases) as Database[];
  // Its name is random and saved before we ask for it. So this one is ours, even
  // if the answer with its ID got lost.
  const asked = used ? null : progress.database_name;
  const all = await listAll(place);
  const isThere = (one: Database | null) =>
    all.find(({ id, name }) => (one ? id === one.id : name === asked));
  const current = isThere(used);
  const left = unused.filter(isThere);

  const known = [current, isThere(lost), ...left]
    .flatMap((one) => one ?? [])
    .filter((one, i, list) => list.findIndex((d) => d.id === one.id) === i);
  // The start of the name only says which ones to ask.
  const others = all.filter(
    (one) =>
      one.name.startsWith(place.name) && !known.some((d) => d.id === one.id),
  );
  const mustAsk = !!lost || others.length > 0 || known.length > 1;
  const holder =
    place.storageId && mustAsk
      ? await findHolder(place, known, others)
      : undefined;

  const record = (one: { id: string | null; name: string }, more: object) =>
    save({
      database_id: one.id,
      database_name: one.name,
      lost_database: asLost(lost),
      unused_databases: JSON.stringify(left),
      database_look_time: now(),
      ...more,
    });
  const chosen = holder ?? current;
  if (chosen) {
    const restored = !!holder && (chosen !== current || !!lost);
    // Made after the loss, and without any ID. So it never had a world.
    const isUnused =
      chosen !== current &&
      lost &&
      current &&
      (await storageOf(place, current.id)) === undefined;
    if (isUnused) left.push(current);
    await record(chosen, {
      // It counts as lost until it works: the Worker still uses another one.
      ...(restored && { lost_database: asLost(chosen) }),
      unused_databases: JSON.stringify(left.filter((d) => d.id !== chosen.id)),
    });
    const emptied = !holder && lost?.id === chosen.id;
    return { id: chosen.id, holdsStorage: !!holder, restored, emptied };
  }
  const name = asked ?? `${place.name}-${crypto.randomUUID().slice(0, 8)}`;
  const lost_database = asLost(lost ?? used);
  await record({ id: null, name }, { lost_database });
  const { result } = await place.api<Listed>("POST", pathOf(place), { name });
  await record({ id: result.uuid, name }, { lost_database });
  const isNew = { holdsStorage: false, restored: false, emptied: false };
  return { id: result.uuid, ...isNew };
}
