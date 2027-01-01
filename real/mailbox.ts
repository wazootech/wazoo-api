import PostalMime from "postal-mime";
import type { ReadCode } from "./account";

// Not part of a longer number, an ID, a color or an HTML entity.
const CODE = /(?<![\w#&.-])\d{6}(?![\w-])/;

/** findCode returns the six-digit code of a sign-in email, given as sent. */
export async function findCode(raw: string): Promise<string | undefined> {
  const { subject = "", text = "", html = "" } = await PostalMime.parse(raw);
  const shown = html
    .replace(/<(style|script|title)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/gi, " ")
    .replace(/<[^>]*>/g, " ");
  for (const part of [subject, text, shown]) {
    const code = CODE.exec(part)?.[0];
    if (code) return code;
  }
  return undefined;
}

/**
 * mailbox reads codes from the mailbox Worker. It waits up to four minutes,
 * because KV can go on saying that a new key is missing for a minute or more.
 */
export function mailbox(
  url: string,
  token: string,
  { attempts = 48, pauseMs = 5_000 } = {},
): ReadCode {
  return async (email) => {
    let last = "no answer";
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) await new Promise((done) => setTimeout(done, pauseMs));
      const res = await fetch(`${url}?address=${encodeURIComponent(email)}`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      }).catch(() => undefined);
      if (res?.status === 401) throw new Error("the mailbox refused the token");
      if (res?.ok) {
        const code = await findCode(await res.text());
        if (code) return code;
        throw new Error("an email arrived, but no six-digit code was found");
      }
      if (res) last = `${res.status}`;
    }
    throw new Error(`no sign-in email arrived; the mailbox's last: ${last}`);
  };
}
