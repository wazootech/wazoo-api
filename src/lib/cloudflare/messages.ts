/** ERRORS has the HTTP status and message of each error that a user can see. */
export const ERRORS = {
  CLOUDFLARE_NOT_AVAILABLE: [
    503,
    "Connecting a Cloudflare account is not available yet.",
  ],
  CLOUDFLARE_SIGN_IN_INVALID: [
    400,
    "This Cloudflare sign-in expired or was already used. Start again.",
  ],
  CLOUDFLARE_SIGN_IN_FAILED: [
    502,
    "Cloudflare did not complete the sign-in. Please try again.",
  ],
  CLOUDFLARE_PERMISSION_MISSING: [
    409,
    "Wazoo needs access to D1 and Workers. Sign in again and allow both.",
  ],
  CLOUDFLARE_NO_ACCOUNT: [
    409,
    "The sign-in gave access to no Cloudflare account. Sign in again and choose one.",
  ],
  CLOUDFLARE_ACCOUNT_CHOICE_NEEDED: [
    409,
    "Choose which Cloudflare account to use, then sign in again.",
  ],
  CLOUDFLARE_SETUP_RUNNING: [
    409,
    "A setup is still running. It ends within 2 minutes.",
  ],
} as const;
