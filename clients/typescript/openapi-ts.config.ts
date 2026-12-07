import { defineConfig } from "@hey-api/openapi-ts";

export default defineConfig({
  // The spec of record lives at the repository root, next to the server that
  // produces it.
  input: "../../openapi/openapi.json",
  output: {
    path: "./src/generated",
    module: {
      extension: ".ts",
    },
  },
});
