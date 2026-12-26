import { beforeEach } from "vitest";
import { ACCESS } from "../../src/lib/cloudflare/access";
import { ACTIVATION } from "../../src/lib/cloudflare/activate";
import { FakeCloudflareApi } from "./cloudflare-api-fake";
import { reply } from "./cloudflare-fake";
import { CLOUDFLARE, useCloudflareHarness } from "./cloudflare-harness";
import { FakeWorldsConnections } from "./worlds-connections-fake";

/** The harness with a fake Cloudflare API and worlds-api behind it. */
export function useSetupHarness() {
  const h = useCloudflareHarness(async (req, url) => {
    if (url.hostname === "api.cloudflare.com") {
      const grant = h.signIn.grant(req);
      if (!grant) return reply({ success: false, errors: [{ code: 1 }] }, 403);
      return s.cloudflare.handle(req, url, grant.accounts);
    }
    return s.worlds.handle(req, url);
  });
  const s = {
    h,
    cloudflare: new FakeCloudflareApi(),
    worlds: {} as FakeWorldsConnections,
    /** Signs in at Cloudflare and finishes the setup. */
    async connect(
      grant: Parameters<typeof h.signIn.approve>[1] = {},
      body: object = {},
    ) {
      const back = h.signIn.approve(await h.start(body), grant);
      return h.call("POST", `${CLOUDFLARE}/finish`, back);
    },
    status: async () => (await h.call("GET", CLOUDFLARE)).body.connection,
  };
  beforeEach(() => {
    ACCESS.maxMs = 18_000;
    s.cloudflare = new FakeCloudflareApi();
    s.worlds = new FakeWorldsConnections(s.cloudflare);
    Object.assign(ACTIVATION, {
      waitMs: 60,
      keyWaitMs: 60,
      retryMs: 5,
      maxRetryMs: 5,
    });
  });
  return s;
}
