import { describe, expect, it } from "vitest";
import { corsOrigin } from "../src/lib/cors-origin";

const preview = "https://pr-previews.preview.console.wazoo.dev";
const versionPreview = "https://a1b2c3d4.preview.console.wazoo.dev";

describe("corsOrigin", () => {
  const consoleOrigin = "https://console.wazoo.dev";
  const localhost = "http://localhost:3000";
  const envs = [
    "prod",
    "preview",
    "dev",
    "qa",
    "test",
    "Preview",
    "",
    undefined,
  ];

  it("allows the production Console only on the production API", () => {
    for (const env of envs) {
      expect(corsOrigin(consoleOrigin, env)).toBe(
        env === "prod" ? consoleOrigin : null,
      );
    }
  });

  it("denies unlisted wazoo.dev origins in every environment", () => {
    for (const origin of [
      "https://api.wazoo.dev",
      "https://console-qa.wazoo.dev",
      "https://docs.wazoo.dev",
      "https://blog.wazoo.dev",
      "https://a.b.wazoo.dev",
      "http://console.wazoo.dev",
    ]) {
      for (const env of envs) {
        expect(corsOrigin(origin, env)).toBeNull();
      }
    }
  });

  it("denies lookalike wazoo.dev domains", () => {
    for (const origin of [
      "https://wazoo.dev",
      "https://wazoo.dev.evil.com",
      "https://evil-wazoo.dev",
      "https://evilwazoo.dev",
      "https://console.wazoo.dev.evil.com",
      "https://console.wazoo.devx",
      "https://wazoo.dev.",
      "https://.wazoo.dev",
    ]) {
      expect(corsOrigin(origin, "prod")).toBeNull();
    }
  });

  it("denies userinfo, ports, paths, and trailing characters", () => {
    for (const origin of [
      "https://a@wazoo.dev",
      "https://a@console.wazoo.dev",
      "https://console.wazoo.dev@evil.com",
      "https://evil.com\\@console.wazoo.dev",
      "https://console.wazoo.dev:8443",
      "https://console.wazoo.dev:443",
      "https://console.wazoo.dev/",
      "https://console.wazoo.dev/path",
      "https://console.wazoo.dev?x=1",
      "https://console.wazoo.dev ",
      " https://console.wazoo.dev",
      "https://CONSOLE.wazoo.dev",
      "console.wazoo.dev",
      "not a url",
    ]) {
      expect(corsOrigin(origin, "prod")).toBeNull();
    }
  });

  it("allows HTTP localhost with a port only on preview and local dev", () => {
    for (const env of envs) {
      expect(corsOrigin(localhost, env)).toBe(
        env === "preview" || env === "dev" ? localhost : null,
      );
    }

    for (const origin of [
      "http://localhost",
      "http://localhost:80",
      "http://localhost:99999",
      "https://localhost:3000",
      "http://localhost:3000@evil.com",
      "http://localhost:3000/path",
      "http://evil-localhost:3000",
      "http://localhost.evil.com:3000",
    ]) {
      for (const env of ["preview", "dev"]) {
        expect(corsOrigin(origin, env)).toBeNull();
      }
    }
  });

  it("allows console preview origins only on the preview API", () => {
    for (const origin of [
      preview,
      versionPreview,
      "https://a.preview.console.wazoo.dev",
      `https://${"a".repeat(63)}.preview.console.wazoo.dev`,
    ]) {
      for (const env of envs) {
        expect(corsOrigin(origin, env)).toBe(env === "preview" ? origin : null);
      }
    }
  });

  it("denies lookalike and unrelated origins", () => {
    for (const origin of [
      undefined,
      "",
      "https://evil.workers.dev",
      "http://pr-previews.preview.console.wazoo.dev",
      "https://pr-previews.preview.console.wazoo.dev.evil.com",
      "https://a.b.preview.console.wazoo.dev",
      "https://-name.preview.console.wazoo.dev",
      "https://NAME.preview.console.wazoo.dev",
      "https://name.preview.console.wazoo.dev:443",
      "https://name.preview.console.wazoo.dev/path",
      "https://name.preview.console.wazoo.dev\n",
      `https://${"a".repeat(64)}.preview.console.wazoo.dev`,
      "https://preview.console.wazoo.dev",
      "https://wazoo-console-preview.ethan-r-davidson.workers.dev",
    ]) {
      for (const env of ["prod", "preview"]) {
        expect(corsOrigin(origin, env)).toBeNull();
      }
    }
  });
});
