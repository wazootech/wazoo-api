import { z } from "@hono/zod-openapi";
import { StorageLocationSchema } from "./storage-location";
import {
  WORLD_TOKEN_MAX_TTL_SECONDS,
  WORLD_TOKEN_SCOPES,
} from "./world-token-policy";

export const resourceId = z
  .string()
  .regex(/^[a-z][a-z0-9-]{2,62}$/)
  .openapi({ description: "Resource ID matching ^[a-z][a-z0-9-]{2,62}$" });

export const worldId = z
  .string()
  .regex(/^w_[0-7][0-9a-hjkmnp-tv-z]{25}$/)
  .openapi({
    description: "World ID minted by worlds-api in w_<ULID> form.",
  });

export const email = z.string().email();

export const nonEmptyString = z.string().min(1);

export const ErrorResponseSchema = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
    }),
  })
  .openapi("ErrorResponse");

/** DatabaseUnavailableSchema is an error that says whether to try again. */
export const DatabaseUnavailableSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    retryable: z.boolean().optional().openapi({
      description: "Whether the same request can work later.",
    }),
  }),
});

export const UserSchema = z
  .object({
    uid: z.string(),
    email: z.string().email(),
    displayName: z.string().nullable(),
    state: z.enum(["ACTIVE"]),
    createTime: z.string().datetime(),
  })
  .openapi("User");

export const WorldSchema = z
  .object({
    id: worldId,
    displayName: z.string(),
    region: z.string(),
    state: z.enum(["ACTIVE", "SUSPENDED", "DELETED"]),
    restorable: z.boolean(),
    backend: z.enum(["worlds-api"]),
    storageLocation: StorageLocationSchema.optional(),
    createTime: z.string().datetime().optional(),
    updateTime: z.string().datetime().optional(),
    deleteTime: z.string().datetime().optional(),
    expireTime: z.string().datetime().optional(),
  })
  .openapi("World");

export const WorldListSchema = z.object({
  worlds: z.array(WorldSchema),
});

export const WorldSingleSchema = z.object({
  world: WorldSchema,
});

export const CreateWorldBodySchema = z
  .object({
    ownerEmail: email.optional(),
    email: email.optional(),
    displayName: nonEmptyString,
    region: z.string().optional().default("auto"),
    provenance: z.boolean().optional().openapi({
      description:
        "Whether the World records when each fact was written or removed, by which API key and from what source. When omitted, the default of the Worlds API applies.",
    }),
  })
  .strict()
  .openapi("CreateWorldRequest", {
    description:
      'Flat create body, e.g. {"displayName":"hello"}. The control plane and the worlds-api data plane use the same shape; unknown keys are rejected.',
  });

export const UpdateWorldBodySchema = z
  .object({
    updateMask: z.string(),
    world: z.object({
      displayName: z.string().optional(),
      region: z.string().optional(),
      state: z.enum(["ACTIVE", "SUSPENDED"]).optional(),
    }),
  })
  .openapi("UpdateWorldRequest");

export const PlatformTokenSchema = z
  .object({
    uid: z.string(),
    name: z.string(),
    scope: z.string().optional(),
    last_used_at: z.string().datetime().nullable().optional(),
    expires_at: z.string().datetime().nullable().optional(),
    createTime: z.string().datetime().optional(),
  })
  .openapi("PlatformToken");

export const PlatformTokenListSchema = z.object({
  tokens: z.array(PlatformTokenSchema),
});

export const PlatformTokenCreateRequestSchema = z
  .object({
    user: z.string().optional(),
    email: email.optional(),
    name: z.string().optional(),
    tokenName: z.string().optional(),
    scope: z.string().optional(),
    expiresAt: z.string().datetime().optional(),
  })
  .openapi("PlatformTokenCreateRequest");

export const PlatformTokenCreateResponseSchema = z
  .object({
    uid: z.string(),
    name: z.string(),
    token: z.string(),
  })
  .openapi("PlatformTokenCreateResponse");

export const PlatformTokenDeleteResponseSchema = z.object({
  token: z.string(),
});

export const PlatformTokenValidateResponseSchema = z.object({
  exp: z.number().int(),
});

const WorldTokenExpirySchema = z.iso.datetime().openapi({
  description: "UTC expiry timestamp for the token.",
});

export const WorldTokenSchema = z
  .object({
    uid: z.string(),
    name: z.string(),
    namespace: z.string().optional(),
    worldId: z.string().optional(),
    scopes: z.array(z.string()).optional(),
    createTime: z.string().datetime().optional(),
    expiresAt: WorldTokenExpirySchema.optional(),
  })
  .openapi("WorldToken");

export const WorldTokenListSchema = z.object({
  tokens: z.array(WorldTokenSchema),
});

export const WorldTokenCreateRequestSchema = z
  .object({
    name: z.string().optional(),
    scopes: z.array(z.enum(WORLD_TOKEN_SCOPES)).nonempty().optional().openapi({
      description: 'Scopes to grant. Defaults to ["data:read", "data:write"].',
    }),
    ttlSeconds: z
      .number()
      .int()
      .min(1)
      .max(WORLD_TOKEN_MAX_TTL_SECONDS)
      .optional()
      .openapi({
        default: WORLD_TOKEN_MAX_TTL_SECONDS,
        description:
          "Token lifetime in seconds from issuance. Defaults to 30 days.",
      }),
  })
  .openapi("WorldTokenCreateRequest");

// Create-only: the one-time wzw_ secret is returned on creation and never
// again, so it is deliberately absent from WorldToken (shared with the list).
export const WorldTokenCreatedSchema = z
  .object({
    ...WorldTokenSchema.shape,
    expiresAt: WorldTokenExpirySchema,
    token: z
      .string()
      .describe(
        "One-time wzw_ secret returned only when the token is created; it cannot be retrieved again.",
      ),
  })
  .openapi("WorldTokenCreated");

export const WorldTokenSingleResponseSchema = z.object({
  token: WorldTokenCreatedSchema,
});

export const UsageEventSchema = z
  .object({
    name: z.string(),
    metric: z.string(),
    quantity: z.number().int(),
    unit: z.string(),
    providerCostMicrocents: z.number().int().nullable().optional(),
    wazooMarkupMicrocents: z.number().int().optional(),
    estimatedCostMicrocents: z.number().int().nullable().optional(),
    billingSource: z.string(),
    createTime: z.string().datetime(),
  })
  .openapi("UsageEvent");

export const UsageRecordRequestSchema = z
  .object({
    user: z.string().optional(),
    email: email.optional(),
    metric: nonEmptyString,
    quantity: z.number().int().positive(),
    unit: z.string().optional().default("count"),
    providerCostMicrocents: z.number().int().optional(),
    wazooMarkupMicrocents: z.number().int().optional().default(0),
    estimatedCostMicrocents: z.number().int().optional(),
    billingSource: z.string().optional().default("BETA_FREE"),
    createTime: z.string().datetime().optional(),
  })
  .openapi("UsageRecordRequest");

export const UsageTotalSchema = z.object({
  metric: z.string(),
  quantity: z.number(),
});

export const LimitSummarySchema = z
  .object({
    metric: z.string(),
    quantity: z.number(),
    limitQuantity: z.number(),
    usagePercent: z.number(),
  })
  .openapi("LimitSummary");

export const QuotaSummarySchema = z
  .object({
    state: z.enum(["OK", "WARN", "THROTTLED"]),
    usagePercent: z.number(),
    limits: z.array(LimitSummarySchema),
  })
  .openapi("QuotaSummary");

export const UsageSummarySchema = z.object({
  usage: z.object({
    world: z.string(),
    total: z.array(UsageTotalSchema),
    events: z.array(UsageEventSchema),
  }),
  quota: QuotaSummarySchema,
});

export const UsageAcceptedSchema = z.object({
  accepted: z.boolean(),
});

export const LimitsListSchema = z.object({
  limits: z.array(
    z.object({
      metric: z.string(),
      limitQuantity: z.number(),
    }),
  ),
});

export const BillingSchema = z
  .object({
    world: z.string(),
    state: z.string(),
    provider: z.string(),
    customerConfigured: z.boolean(),
    subscriptionConfigured: z.boolean(),
    paymentRequired: z.boolean(),
  })
  .openapi("Billing");

export const BillingResponseSchema = z.object({
  billing: BillingSchema,
  quota: QuotaSummarySchema,
});

export const InvoicesListSchema = z.object({
  invoices: z.array(z.unknown()),
});

export const worldIdParam = z.object({
  worldId: worldId.openapi({
    param: { name: "worldId", in: "path", required: true },
  }),
});

export const tokenNameParam = z.object({
  tokenName: z
    .string()
    .openapi({ param: { name: "tokenName", in: "path", required: true } }),
});

export const tokenUidParam = z.object({
  tokenUid: z
    .string()
    .openapi({ param: { name: "tokenUid", in: "path", required: true } }),
});

export const emailQuery = z.object({
  email: email.optional().openapi({
    param: {
      name: "email",
      in: "query",
      description:
        "User email to operate on when using an admin token. User tokens ignore this parameter.",
    },
  }),
});

export const userQuery = z.object({
  user: z
    .string()
    .optional()
    .openapi({
      param: { name: "user", in: "query" },
    }),
});

export const usageRangeQuery = z.object({
  email: email.optional().openapi({
    param: { name: "email", in: "query" },
  }),
  from: z
    .string()
    .optional()
    .openapi({
      param: {
        name: "from",
        in: "query",
        description:
          "Start of the range: a UTC date or timestamp, such as 2026-12-04 or 2026-12-04T10:00:00Z. Recorded events count from this moment. REQUESTS, SPARQL_RUNS, QUADS_IMPORTED and QUADS_EXPORTED are kept per UTC day for 400 days, so they include the whole day.",
      },
    }),
  to: z
    .string()
    .optional()
    .openapi({
      param: {
        name: "to",
        in: "query",
        description:
          "End of the range, in the same form as `from`. Recorded events count up to this moment (a date means its start); the four counts kept per day include the whole day.",
      },
    }),
});

export const LoginRequestSchema = z
  .object({
    email: z.string().openapi({
      description:
        "Email address to send the magic-link code to. Matched case-insensitively.",
    }),
  })
  .openapi("LoginRequest");

export const LoginResponseSchema = z
  .object({ ok: z.literal(true) })
  .openapi("LoginResponse", {
    description:
      "Always `{ ok: true }` for accepted, rate-limited, unconfigured, or empty requests, so the endpoint does not reveal which emails have an account.",
  });

export const VerifyRequestSchema = z
  .object({
    email: z.string(),
    code: z.string().openapi({ description: "WorkOS magic-auth code." }),
    ageConfirmed: z.boolean().optional().openapi({
      description:
        "Required `true` when the email does not yet have an account (13+ age gate).",
    }),
    country: z.string().optional().openapi({
      description:
        "Required when the email does not yet have an account: an ISO 3166-1 alpha-2 code from `GET /v1/auth/countries`.",
      example: "US",
    }),
  })
  .openapi("VerifyRequest");

export const VerifyResponseSchema = z
  .object({
    token: z
      .string()
      .openapi({ description: "Platform session token (wzp_)." }),
  })
  .openapi("VerifyResponse");

export const WorkosSessionRequestSchema = z
  .object({
    email: z.string(),
    displayName: z.string().optional(),
    ageConfirmed: z.boolean().optional().openapi({
      description:
        "Required `true` when the email does not yet have an account (13+ age gate).",
    }),
    country: z.string().optional().openapi({
      description:
        "Required when the email does not yet have an account: an ISO 3166-1 alpha-2 code from `GET /v1/auth/countries`.",
      example: "US",
    }),
  })
  .openapi("WorkosSessionRequest");

export const SignupCountriesSchema = z
  .object({ countries: z.array(z.string()) })
  .openapi("SignupCountries", {
    description: "ISO 3166-1 alpha-2 codes a new account can be opened from.",
  });

export const WorkosSessionResponseSchema = z
  .object({
    token: z.string(),
    expiresAt: z.string().datetime(),
  })
  .openapi("WorkosSessionResponse");
