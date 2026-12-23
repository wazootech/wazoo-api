import type { CloudflareApi } from "./api";
import { ConnectError, type CloudflareAccount } from "./errors";

const PAGE = 50;

/** grantedAccounts lists the accounts that the user gave access to. */
async function grantedAccounts(
  api: CloudflareApi,
): Promise<CloudflareAccount[]> {
  const accounts: CloudflareAccount[] = [];
  for (let page = 1; ; page++) {
    const { result, total } = await api<CloudflareAccount[]>(
      "GET",
      `/accounts?per_page=${PAGE}&page=${page}`,
    );
    accounts.push(...result.map(({ id, name }) => ({ id, name })));
    if (result.length === 0 || accounts.length >= total) return accounts;
  }
}

/**
 * chooseAccount returns the account to use: the one the user chose, else the one
 * connected before, else the only one there is. It never guesses between several.
 */
export async function chooseAccount(
  api: CloudflareApi,
  chosenId: string | null,
  earlierId: string | null,
): Promise<CloudflareAccount> {
  const accounts = await grantedAccounts(api);
  if (accounts.length === 0) throw new ConnectError("CLOUDFLARE_NO_ACCOUNT");
  if (chosenId) {
    const chosen = accounts.find(({ id }) => id === chosenId);
    if (chosen) return chosen;
    throw new ConnectError("CLOUDFLARE_ACCOUNT_CHOICE_NEEDED", accounts);
  }
  const earlier = accounts.find(({ id }) => id === earlierId);
  if (earlier) return earlier;
  if (accounts.length === 1) return accounts[0]!;
  throw new ConnectError("CLOUDFLARE_ACCOUNT_CHOICE_NEEDED", accounts);
}
