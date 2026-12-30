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
  headers: Headers;
  raw: ReadableStream;
  setReject(reason: string): void;
};

const worker = {
  async email(message: Email, env: Env): Promise<void> {
    // Only the test's own addresses are ever stored.
    if (!message.to.startsWith("e2e-"))
      return message.setReject("Unknown user");
    const subject = message.headers.get("subject") ?? "";
    const text = await new Response(message.raw).text();
    await env.MAIL.put(
      message.to.toLowerCase(),
      JSON.stringify({ subject, text }),
      { expirationTtl: 600 },
    );
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const allowed = `Bearer ${env.MAILBOX_TOKEN}`;
    if (
      !env.MAILBOX_TOKEN ||
      request.headers.get("authorization") !== allowed
    ) {
      return new Response(null, { status: 401 });
    }
    const address = new URL(request.url).searchParams.get("address") ?? "";
    const found = await env.MAIL.get(address.toLowerCase());
    return found ? new Response(found) : new Response(null, { status: 404 });
  },
};

export default worker;
