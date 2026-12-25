import { worldId as worldIdSchema } from "../lib/schemas";
import * as z from "zod/v4";

const values = z.array(z.string()).max(1000).optional();
const terms = z.strictObject({
  subjects: values,
  predicates: values,
  graphs: values,
});

/** searchInput mirrors Worlds API search bounds and keeps MCP's default limit. */
export const searchInput = z.strictObject({
  worldId: worldIdSchema.describe("World ID to search"),
  query: z.string().min(1).describe("Search query"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Max results (default 10)"),
  minScore: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe(
      "Minimum score. The result's mode says how to read scores. In keyword mode they reflect rank only: the best match is always 1. In hybrid mode a match found by only one method scores at most 0.5. In semantic mode they measure similarity. Fallback mode ignores this.",
    ),
  filter: z
    .strictObject({ include: terms.optional(), exclude: terms.optional() })
    .optional()
    .describe(
      "Include or exclude exact subjects, predicates and graphs before ranking. Write IRIs bare, without angle brackets. Keep lists short (up to 1,000 values each).",
    ),
});
