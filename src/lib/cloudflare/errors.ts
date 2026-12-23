import type { Context } from "hono";
import type { AppEnv } from "../../env";
import { respond } from "../http";
import { ERRORS } from "./messages";

/** ConnectErrorCode is an error code of the Cloudflare endpoints. */
export type ConnectErrorCode = keyof typeof ERRORS;

/** connectErrorMessage is what the user reads. */
export const connectErrorMessage = (code: ConnectErrorCode): string =>
  ERRORS[code][1];

/** CloudflareAccount is an account that the user gave access to. */
export type CloudflareAccount = { id: string; name: string };

/** ConnectError stops a sign-in or setup with a reason for the user. */
export class ConnectError extends Error {
  /** Set when our access to the user's Cloudflare account may still be open. */
  accessNotice?: string;

  constructor(
    readonly code: ConnectErrorCode,
    readonly accounts?: CloudflareAccount[],
    /** What the message is about, for example names in the user's account. */
    names: string[] = [],
  ) {
    const about = names.length > 0 ? ` (${names.join(", ")})` : "";
    super(ERRORS[code][1] + about);
  }
}

/** connectErrorResponse returns the error to the user. */
export function connectErrorResponse(c: Context<AppEnv>, error: ConnectError) {
  const { code, message, accounts, accessNotice } = error;
  return respond(
    c,
    {
      error: {
        code,
        message,
        ...(accounts && { accounts }),
        ...(accessNotice && { accessNotice }),
      },
    },
    ERRORS[code][0],
  );
}
