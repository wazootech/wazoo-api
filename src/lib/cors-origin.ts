// Console PR previews use a single DNS label for the branch or version.
const CONSOLE_PREVIEW_ORIGIN =
  /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.preview\.console\.wazoo\.dev$/;

/** Returns the Access-Control-Allow-Origin value, or null to deny. */
export function corsOrigin(
  origin: string | undefined,
  wazooEnv: string | undefined,
): string | null {
  if (wazooEnv === "prod") {
    return origin === "https://console.wazoo.dev" ? origin : null;
  }
  if (!origin) return null;
  if (wazooEnv === "preview" && CONSOLE_PREVIEW_ORIGIN.test(origin)) {
    return origin;
  }
  if (wazooEnv !== "preview" && wazooEnv !== "dev") return null;

  // Require a bare, canonical HTTP localhost origin with an explicit port.
  try {
    const url = new URL(origin);
    if (
      url.origin === origin &&
      url.protocol === "http:" &&
      url.hostname === "localhost" &&
      url.port !== ""
    ) {
      return origin;
    }
  } catch {
    return null;
  }
  return null;
}
