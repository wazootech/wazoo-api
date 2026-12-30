import { defineConfig } from "vitest/config";

// Tests against the real providers. Run by .github/workflows/real-providers.yml.
export default defineConfig({
  test: { include: ["real/**/*.test.ts"], testTimeout: 300_000 },
});
