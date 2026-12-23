import {
  CloudflareConnectionResponseSchema,
  CloudflareErrorSchema,
} from "./schemas";

/** common is what every Cloudflare route shares. */
export const common = {
  tags: ["Cloudflare"],
  security: [{ bearerPlatformToken: [] }],
};

/** failure describes an error answer. */
export const failure = (description: string) => ({
  description,
  content: { "application/json": { schema: CloudflareErrorSchema } },
});

/** jsonBody describes a required JSON body. */
export const jsonBody = <T>(schema: T) => ({
  required: true,
  content: { "application/json": { schema } },
});

/** connection is the answer with the connection. */
export const connection = {
  description: "The connection",
  content: {
    "application/json": { schema: CloudflareConnectionResponseSchema },
  },
};

/** shared has the errors of every Cloudflare route. */
export const shared = {
  401: failure("Not signed in as a user."),
  403: failure(
    "The token lacks the scope (PERMISSION_DENIED). Changes need `cloudflare.write`, which console sessions have. A session from before this feature lacks it: sign in to Wazoo again.",
  ),
  503: failure(
    "Connecting Cloudflare is not available here (CLOUDFLARE_NOT_AVAILABLE).",
  ),
};
