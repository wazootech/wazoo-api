import { defineConfig } from "vitest/config";

// Tests against the real providers. Run by .github/workflows/real-providers.yml,
// whose time limit has to leave room for both of these.
export default defineConfig({
  test: {
    include: ["real/**/*.test.ts"],
    testTimeout: 600_000,
    // Deleting the account after a failure, with its retries.
    hookTimeout: 600_000,
  },
});
