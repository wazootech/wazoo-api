import { randomInt } from "node:crypto";

/** Says whether a value is a canonical world ID (w_<lowercase ULID>). */
export function isWorldId(value) {
  return (
    typeof value === "string" && /^w_[0-7][0-9a-hjkmnp-tv-z]{25}$/.test(value)
  );
}

const CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz";

/** Returns a random, well-formed world ID that no world holds. */
export function randomWorldId() {
  let id = "w_0";
  for (let i = 0; i < 25; i++) id += CROCKFORD[randomInt(32)];
  return id;
}
