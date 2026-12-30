/**
 * An Email Worker that keeps the last email sent to each test address for ten
 * minutes, so a test can read a sign-in code without a person or a mailbox.
 */
type Env = {
  MAIL: {
    get(key: string): Promise<string | null>;
    put(
      key: string,
      value: string,
      options: { expirationTtl: number },
    ): Promise<void>;
  };
  MAILBOX_TOKEN: string;
};

type Email = {
  to: string;
  raw: ReadableStream;
  rawSize: number;
  setReject(reason: string): void;
};

/** The addresses the test makes: `e2e+<uuid>@<domain>`. */
const TEST_ADDRESS = /^e2e\+[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}@/;
/** Far more than a sign-in email needs. */
const MAX_BYTES = 256 * 1024;

async function digest(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).join();
}

const worker = {
  async email(message: Email, env: Env): Promise<void> {
    const address = message.to.toLowerCase();
    if (!TEST_ADDRESS.test(address)) return message.setReject("Unknown user");
    if (message.rawSize > MAX_BYTES) return message.setReject("Too large");
    const raw = await new Response(message.raw).text();
    await env.MAIL.put(address, raw, { expirationTtl: 600 });
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    if (!env.MAILBOX_TOKEN) return new Response(null, { status: 401 });
    // Digests, so that the time this takes says nothing about the token.
    const [given, wanted] = await Promise.all([
      digest(request.headers.get("authorization") ?? ""),
      digest(`Bearer ${env.MAILBOX_TOKEN}`),
    ]);
    if (given !== wanted) return new Response(null, { status: 401 });
    const address = new URL(request.url).searchParams.get("address") ?? "";
    const found = address && (await env.MAIL.get(address.toLowerCase()));
    return found
      ? new Response(found, { headers: { "content-type": "text/plain" } })
      : new Response(null, { status: 404 });
  },
};

export default worker;
