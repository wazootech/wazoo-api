/**
 * `--dry-run` for the operational scripts: every request goes to the in-memory
 * mock and any real admin token is replaced, so no network or credentials are
 * used. Import this first, before any module that reads env or calls fetch.
 */
import { createMockFetch, MOCK_ADMIN_TOKEN } from "./mock.mjs";

const flag = process.argv.indexOf("--dry-run", 2);
if (flag !== -1) {
  // Drop the flag so positional arguments keep their places.
  process.argv.splice(flag, 1);
  process.env.WAZOO_PLATFORM_ADMIN_TOKEN = MOCK_ADMIN_TOKEN;
  globalThis.fetch = createMockFetch();
  console.error("Dry run: using the in-memory mock, no network requests.");
}
