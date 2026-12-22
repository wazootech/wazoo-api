/** Env and target-host helpers shared by the operational scripts. */

function throwMissing(message) {
  throw new Error(message);
}

/** Returns a required env value, or reports it missing through `onMissing`. */
export function required(name, onMissing = throwMissing) {
  const value = process.env[name];
  if (!value) {
    onMissing(`Missing required environment variable: ${name}`);
  }
  return value;
}

/** Ends a base URL with one slash and drops a trailing `/v1`. */
export function normalizeBaseUrl(value) {
  const url = value.endsWith("/") ? value : `${value}/`;
  return url.endsWith("/v1/") ? url.slice(0, -3) : url;
}

/** Returns the origin to call; an override may only name the same HTTPS host. */
export function target(name, override, hostname) {
  const value = override ?? `https://${hostname}`;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.hostname !== hostname) {
    throw new Error(`${name} must be https://${hostname}, got ${value}`);
  }
  return url.origin;
}
