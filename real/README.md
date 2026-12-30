# Tests against the real providers

`account.test.ts` makes a new account in production with a real sign-in email,
has a real AI agent read a World over MCP, deletes the account and checks its
token is refused. It needs no person and no Wazoo credential: the account is new
each run.

`tests/real-account-flow.test.ts` runs the same sign-up and deletion code against
the app in memory, and `tests/real-mailbox.test.ts` tests the mailbox, on every
pull request.

## One-time setup

The test signs up as `e2e+<random>@<domain>`.

1. Choose a domain on Cloudflare that receives no other email. Email Routing
   takes over the mail records of the domain it is turned on for, so never use
   one that people get email at.
1. In `mailbox/`, create a KV namespace, put its ID in `wrangler.toml`, deploy,
   and set the secret `MAILBOX_TOKEN` to a long random value.
1. In that domain's Email Routing settings, turn on subaddressing. Then add a
   rule that sends `e2e@<domain>` to the Worker. No catch-all rule is needed.
1. In this repository's Actions settings, add the secret `E2E_MAILBOX_TOKEN` and
   the variables `E2E_MAILBOX_DOMAIN` and, last, `E2E_MAILBOX_URL`, which turns
   the workflow on.
1. For the agent step, also set the secret `ANTHROPIC_API_KEY`, from a workspace
   with a low spend limit. Each run then makes one paid model request, or two if
   the first gets no answer.
1. Run the `real-providers` workflow by hand and read its log.

Until `E2E_MAILBOX_URL` is set, the workflow is skipped.

Sign-in codes are limited to five an hour for one mailbox, `+` part ignored. After
five runs in an hour, the test says that no email arrived.

## What a run leaves behind

- The World's database, until worlds-api purges deleted Worlds.
- The email, in the mailbox Worker for ten minutes.
- The account, if the run fails with "the test account was not deleted" or stops
  while signing up. Look for `e2e+` addresses in WorkOS and in the `users` table.
