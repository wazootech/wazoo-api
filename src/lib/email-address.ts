/** The longest address that mail can be delivered to (RFC 5321). */
export const MAX_EMAIL_LENGTH = 254;

/**
 * readEmail returns an email as accounts store it, or "" when it is missing or
 * too long to be one, so that callers answer both the same way.
 */
export function readEmail(value: unknown): string {
  if (typeof value !== "string") return "";
  const email = value.trim().toLowerCase();
  return email.length > MAX_EMAIL_LENGTH ? "" : email;
}
