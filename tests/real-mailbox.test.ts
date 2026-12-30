import { afterEach, describe, expect, it, vi } from "vitest";
import { findCode, mailbox } from "../real/mailbox";
import worker from "../real/mailbox/worker";

const ADDRESS = "e2e+0b8f3c1e-1111-4222-8333-444455556666@mail.test";
const email = (headers: string[], body: string) =>
  [...headers, "", body].join("\r\n");

function setUp(token = "secret") {
  const kept = new Map<string, string>();
  const env = {
    MAIL: {
      get: async (key: string) => kept.get(key) ?? null,
      put: async (key: string, value: string) => void kept.set(key, value),
    },
    MAILBOX_TOKEN: token,
  };
  const receive = async (to: string, raw: string, rawSize = raw.length) => {
    const setReject = vi.fn();
    const body = new Response(raw).body!;
    await worker.email({ to, raw: body, rawSize, setReject }, env);
    return setReject;
  };
  const read: typeof fetch = async (input, init) =>
    worker.fetch(new Request(input, init), env);
  return { kept, receive, read };
}

const quick = { attempts: 2, pauseMs: 0 };

describe("finding the code of a sign-in email", () => {
  it.each([
    ["a subject", ["Subject: 654321 is your code"], "Hello"],
    [
      "an encoded subject",
      ["Subject: =?utf-8?Q?Your_code_is_654321?="],
      "Hello",
    ],
    [
      "a text body, not the headers",
      ["Subject: Sign in", "Message-ID: <222222@x>"],
      "Use 654321 now",
    ],
    [
      "a base64 body",
      ["Content-Type: text/plain", "Content-Transfer-Encoding: base64"],
      btoa("Your code is 654321."),
    ],
    [
      "HTML with six-digit colors",
      [
        "Content-Type: text/html",
        "Content-Transfer-Encoding: quoted-printable",
      ],
      '<style>p{color:#111827}</style><p style=3D"color:#333333">654=\r\n321</p>',
    ],
  ])("reads %s", async (_name, headers, body) => {
    expect(await findCode(email(headers, body))).toBe("654321");
  });

  it("finds none in an email without one", async () => {
    const raw = email(["Subject: Hello"], "Call 5551234567 or see #333333");
    expect(await findCode(raw)).toBe(undefined);
  });
});

describe("the mailbox", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps a test's email and gives its code to the token's holder", async () => {
    const { receive, read } = setUp();
    vi.stubGlobal("fetch", read);
    const raw = email(["Subject: Sign in"], "Use 654321");
    expect(await receive(ADDRESS, raw)).not.toHaveBeenCalled();
    expect(await mailbox("https://box.test", "secret", quick)(ADDRESS)).toBe(
      "654321",
    );
    await expect(
      mailbox("https://box.test", "wrong", quick)(ADDRESS),
    ).rejects.toThrow("refused the token");
  });

  it("gives nothing to anyone while it has no token", async () => {
    const { read } = setUp("");
    const headers = { authorization: "Bearer " };
    const res = await read(`https://box.test?address=${ADDRESS}`, { headers });
    expect(res.status).toBe(401);
  });

  it("refuses other addresses and large emails", async () => {
    const { kept, receive } = setUp();
    expect(await receive("ethan@mail.test", "x")).toHaveBeenCalled();
    expect(await receive("e2e+guess@mail.test", "x")).toHaveBeenCalled();
    expect(await receive(ADDRESS, "x", 1_000_000)).toHaveBeenCalled();
    expect(kept.size).toBe(0);
  });

  it("says whether no email came or the email had no code", async () => {
    const { receive, read } = setUp();
    vi.stubGlobal("fetch", read);
    const code = () => mailbox("https://box.test", "secret", quick)(ADDRESS);
    await expect(code()).rejects.toThrow("no sign-in email arrived");
    await receive(ADDRESS, email(["Subject: Hello"], "none"));
    await expect(code()).rejects.toThrow("no six-digit code");
  });
});
