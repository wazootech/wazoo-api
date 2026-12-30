# Tests against the real providers

`account.test.ts` makes a new account with a real sign-in email, has a real AI
agent read a World over MCP, deletes the account and checks its token is
refused. It needs no person and no Wazoo credential: the account is new each
run.

`tests/real-account-flow.test.ts` runs the same sign-up and deletion code against
the app in memory on every pull request.

## One-time setup

1. Choose a domain or subdomain on Cloudflare to receive the test's email.
1. In `mailbox/`, create a KV namespace, put its ID in `wrangler.toml`, deploy,
   and set the secret `MAILBOX_TOKEN` to a long random value.
1. In Email Routing for that domain, send all addresses to the Worker.
1. In this repository's Actions settings, set the variables `E2E_MAILBOX_URL`
   and `E2E_MAILBOX_DOMAIN` and the secret `E2E_MAILBOX_TOKEN`.
1. For the agent step, also set the secret `ANTHROPIC_API_KEY`. Each run then
   makes one paid model request.

Until the mailbox is set up, the workflow is skipped.
