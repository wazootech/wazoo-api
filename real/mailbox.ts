import type { ReadCode } from "./account";

/** Message is what the mailbox Worker keeps of an email. */
export type Message = { subject: string; text: string };

/** findCode returns the six-digit code of a sign-in email. */
export function findCode({ subject, text }: Message): string | undefined {
  // Only the body after the headers, which hold dates and IDs.
  const body = text.slice(text.search(/\r?\n\r?\n/) + 1);
  return /\b\d{6}\b/.exec(subject)?.[0] ?? /\b\d{6}\b/.exec(body)?.[0];
}

/** mailbox reads codes from the mailbox Worker, waiting up to two minutes. */
export function mailbox(url: string, token: string): ReadCode {
  return async (email) => {
    for (let attempt = 0; attempt < 40; attempt++) {
      const res = await fetch(`${url}?address=${encodeURIComponent(email)}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const code = findCode((await res.json()) as Message);
        if (code) return code;
      } else if (res.status !== 404) {
        throw new Error(`mailbox answered ${res.status}`);
      }
      await new Promise((done) => setTimeout(done, 3_000));
    }
    throw new Error("no sign-in email arrived");
  };
}
