/** Keeps credentials out of everything the operational scripts print or throw. */
const secrets = new Set();

/** Remembers a token value to hide, whatever its format; returns it. */
export function secret(value) {
  if (value) secrets.add(value);
  return value;
}

/** Replaces remembered values and Wazoo-style tokens (wzp_, wzw_) in text. */
export function redact(value) {
  let text = String(value);
  // Longest first, so a secret that contains another is hidden whole.
  for (const known of [...secrets].sort((a, b) => b.length - a.length))
    text = text.replaceAll(known, "[redacted]");
  return text.replace(/wz[a-z]_[\w-]+/g, "[redacted]");
}
