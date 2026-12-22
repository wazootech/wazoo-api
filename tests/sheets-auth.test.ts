import { generateKeyPairSync } from "node:crypto";
import { it, expect, vi, afterEach } from "vitest";
import { getAccessToken } from "../src/lib/sheets-auth";
import { getApprovedEmails } from "../src/lib/beta-allowlist";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const account = (name: string) =>
  JSON.stringify({
    client_email: name + "@example.com",
    private_key: privateKey,
  });
afterEach(() => vi.unstubAllGlobals());
it("separates cached Google credentials and allowlists by source", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ access_token: "one", expires_in: 3600 }),
    )
    .mockResolvedValueOnce(Response.json({ values: [["a", "", "", "TRUE"]] }))
    .mockResolvedValueOnce(Response.json({ values: [] }))
    .mockResolvedValueOnce(
      Response.json({ access_token: "two", expires_in: 3600 }),
    )
    .mockResolvedValueOnce(Response.json({ values: [["b", "", "", "TRUE"]] }));
  vi.stubGlobal("fetch", fetch);
  expect(await getApprovedEmails(account("one"), "first")).toEqual(
    new Set(["a"]),
  );
  expect(await getApprovedEmails(account("one"), "second")).toEqual(new Set());
  expect(await getApprovedEmails(account("two"), "second")).toEqual(
    new Set(["b"]),
  );
  expect(await getAccessToken(account("two"))).toBe("two");
  expect(fetch).toHaveBeenCalledTimes(5);
});
it("keeps OAuth error bodies out of exceptions", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(new Response("sensitive detail", { status: 403 })),
  );
  await expect(getAccessToken(account("three"))).rejects.toThrow(
    /^Google OAuth2 token request failed: 403$/,
  );
});
