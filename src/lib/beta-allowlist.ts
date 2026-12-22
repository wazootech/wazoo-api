import { getAccessToken } from "./sheets-auth";

import { sha256Hex } from "./crypto";
interface AllowlistCache {
  source: string;
  emails: Set<string>;
  expiresAt: number;
}

let cache: AllowlistCache | null = null;
const TTL_MS = 60_000;
const DEFAULT_SHEET_ID = "1LPzBKy8ZPSUgh4V44PeXYM1p2o7L4d_ceFE__CIPr6o";

async function fetchAllowlist(
  serviceAccountKey: string,
  sheetId: string,
): Promise<Set<string>> {
  const token = await getAccessToken(serviceAccountKey);
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/'Form Responses 1'!B2:E`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) {
    throw new Error(`Google Sheets API error: ${res.status}`);
  }

  const { values = [] } = (await res.json()) as { values?: string[][] };
  const emails = new Set<string>();

  for (const row of values) {
    const email = row[0]?.trim().toLowerCase();
    const approved = row[3]?.trim().toUpperCase();
    if (email && approved === "TRUE") {
      emails.add(email);
    }
  }

  return emails;
}

export async function getApprovedEmails(
  serviceAccountKey: string,
  sheetId?: string,
): Promise<Set<string>> {
  const targetSheetId = sheetId || DEFAULT_SHEET_ID;

  if (!serviceAccountKey) {
    throw new Error(
      "GOOGLE_SERVICE_ACCOUNT_KEY is not configured; cannot verify the beta allowlist",
    );
  }

  const source = await sha256Hex(
    JSON.stringify([targetSheetId, serviceAccountKey]),
  );
  if (cache?.source === source && cache.expiresAt > Date.now()) {
    return cache.emails;
  }

  try {
    const emails = await fetchAllowlist(serviceAccountKey, targetSheetId);
    cache = { source, emails, expiresAt: Date.now() + TTL_MS };
    return emails;
  } catch (error) {
    // A stale allowlist is still a real allowlist, so serve it rather than
    // locking every beta user out over a transient Sheets error.
    if (cache?.source === source) {
      console.error(
        "[beta-allowlist] Sheets fetch failed; serving stale allowlist",
        error,
      );
      return cache.emails;
    }
    // Never fall back to a hardcoded identity here. Denying everyone is
    // recoverable; quietly granting one account is not, because it reads as
    // "not approved for the beta" to every other user while looking healthy.
    console.error("[beta-allowlist] Sheets fetch failed with no cache", error);
    throw error;
  }
}

export function clearAllowlistCache(): void {
  cache = null;
}

/**
 * Fail-closed membership check for session-minting paths (memory#68): an
 * unreadable allowlist means nobody is approved.
 */
export async function isApprovedEmail(
  env: {
    GOOGLE_SERVICE_ACCOUNT_KEY?: string;
    BETA_ALLOWLIST_SHEET_ID?: string;
  },
  email: string,
): Promise<boolean> {
  try {
    const approved = await getApprovedEmails(
      env.GOOGLE_SERVICE_ACCOUNT_KEY ?? "",
      env.BETA_ALLOWLIST_SHEET_ID,
    );
    return approved.has(email);
  } catch (error) {
    console.error("[beta-allowlist] could not load allowlist; denying", error);
    return false;
  }
}
