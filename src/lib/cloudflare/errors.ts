import type { Context } from "hono";
import type { AppEnv } from "../../env";
import { respond } from "../http";
import { ERRORS } from "./messages";
import type { Database } from "./store";

/** ConnectErrorCode is an error code of the Cloudflare endpoints. */
export type ConnectErrorCode = keyof typeof ERRORS;

/**
 * connectErrorMessage is what the user reads. A saved code can be unknown here,
 * after a newer version that saved it was reverted.
 */
export const connectErrorMessage = (code: ConnectErrorCode): string => {
  const known: Partial<typeof ERRORS> = ERRORS;
  return (known[code] ?? ERRORS.CLOUDFLARE_CHECK_FAILED)[1];
};

/** CloudflareAccount is an account that the user gave access to. */
export type CloudflareAccount = { id: string; name: string };

/** ConnectError stops a sign-in or setup with a reason for the user. */
export class ConnectError extends Error {
  /** Set when our access to the user's Cloudflare account may still be open. */
  accessNotice?: string;

  constructor(
    readonly code: ConnectErrorCode,
    readonly accounts?: CloudflareAccount[],
    /** The copies of our database that the message is about. */
    readonly databaseCopies?: Database[],
  ) {
    const names = databaseCopies?.map(({ name }) => name).join(", ");
    const about = names ? ` (${names})` : "";
    super(ERRORS[code][1] + about);
  }
}

/** connectErrorResponse returns the error to the user. */
export function connectErrorResponse(c: Context<AppEnv>, error: ConnectError) {
  const { code, message, accounts, databaseCopies, accessNotice } = error;
  return respond(
    c,
    {
      error: {
        code,
        message,
        ...(accounts && { accounts }),
        ...(databaseCopies && { databaseCopies }),
        ...(accessNotice && { accessNotice }),
      },
    },
    ERRORS[code][0],
  );
}
