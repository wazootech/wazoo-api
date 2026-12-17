# Runbook: hybrid search on the Voice Agent Demo world

Turns on hybrid (keyword + vector) search for the Voice Agent Demo world by
bringing our own OpenAI key (BYOK). Tracks
[wazoo-api#140](https://github.com/wazootech/wazoo-api/issues/140); background
in [wazoo-api#133](https://github.com/wazootech/wazoo-api/issues/133),
[worlds-api#1](https://github.com/wazootech/worlds-api/issues/1) and
[worlds-api#268](https://github.com/wazootech/worlds-api/issues/268).

**Status: drafted, not run.** Every step below was written from code, not from a
live run. Steps marked **Ethan runs this** need his key or production access.
Hybrid search has never run live on production (worlds-api#268), so this run is
also the first live proof of the path.

Code read for this runbook: wazoo-api `ffd3984`, worlds-api `b9c5a9e`,
worlds-cloudflare `fee2f82`, wazoo-voice-agent `7e2aead` (all `main`,
2026-12-13).

## How it works today

- **Credential.** A namespace holds one encrypted key per provider (`openai` or
  `openrouter`). On the hosted platform the namespace is the user's uid.
  wazoo-api exposes it as `PUT /v1/users/me/embedding-providers/{provider}` and
  forwards to worlds-api's `/namespaces/{uid}/embedding-providers/{provider}`
  with the service admin key (`src/routes/embedding-providers/handlers.ts`). The
  key is write-only: responses carry only `fingerprint` and `last4`.
- **Deployment switch.** There is no mode flag. worlds-api embeds only when the
  Worker has a usable `EMBEDDING_KEK_V1` and a `VECTORIZE_INDEX` binding
  (worlds-api `src/lib/embeddings/service.ts`, `src/env.ts`). The registry says
  the prod KEK is set, confirmed 2026-12-07 (worlds-api `secret-registry.md`).
  Without it the credential `PUT` returns 503 `EMBEDDINGS_NOT_CONFIGURED`.
- **Model.** A world's `embeddingModel` must be an allowlisted
  `provider/model` id (worlds-api `src/lib/embeddings/catalog.ts`):
  `openai/text-embedding-3-small` (recommended), `openai/text-embedding-3-large`,
  legacy `openai/text-embedding-ada-002`, and
  `openrouter/openai/text-embedding-3-small|large`. All are pinned to 1536
  dimensions, the width of the shared Vectorize index. A bare
  `text-embedding-3-small` is rejected with 400; the issue body's example uses
  that bare form and would fail.
- **Where the model is set.** Only on the data plane: `PATCH
https://data.wazoo.dev/worlds/{worldId}` (worlds-api
  `src/routes/worlds/handlers-update.ts`). wazoo-api's `PATCH /v1/worlds/{id}`
  accepts only `displayName`, `region` and `state` and never forwards
  `embeddingModel` (wazoo-api `src/routes/worlds/update.ts`). Setting a model
  needs an active credential for that provider, else 400
  `EMBEDDING_CREDENTIAL_REQUIRED`, and marks the world `stale`.
- **Reindex.** `POST /worlds/{worldId}/reindex` embeds the chunks and sets
  `ready` only with zero vector failures (worlds-api `src/routes/reindex/run.ts`).
  It is not automatic, because it spends the key.
- **Status.** `embeddingStatus` appears on the data plane's
  `GET /worlds/{worldId}`, not on wazoo-api's world resource (wazoo-api
  `src/routes/worlds/shared.ts` has no such field). Values: `unconfigured`,
  `no_credential`, `invalid`, `stale`, `partial`, `ready` (worlds-api
  `src/lib/embeddings/store/world-state.ts`).
- **Search mode.** Search reports the mode that ran. worlds-cloudflare
  `src/cloudflare/search-index/cloudflare-search-index-fusion.ts` returns
  `hybrid` only when both keyword and vector lists have hits, `semantic` when
  only vectors hit, and `keyword` when no vectors hit. A paraphrase with no
  shared words therefore shows `semantic`, not `hybrid`. Engine errors give
  `fallback` (worlds-api `src/routes/search.ts`).
- **Lag.** Vectorize is eventually consistent. On QA, hybrid results appeared
  55 to 77 s after a reindex (worlds-api `docs/byok-embeddings-design.md` §4.1,
  worlds-api#144).
- **Budgets.** Per namespace per UTC day: 20,000 embedded texts for import and
  reindex, 5,000 query embeds for search (defaults in worlds-api `src/env.ts`).
  Search past the query budget degrades to keyword.

## Prerequisites

| What                       | Name (never the value)              | Where                                                                                                                                                                                                                        |
| -------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenAI key with a hard cap | `OPENAI_API_KEY` (name from #140)   | Vault only. Creating it spends money, so a person does it. worlds-api#268 needs the same kind of key; one capped key can serve both.                                                                                         |
| Platform token             | a `wzp_` token with `users.write`   | Console session tokens carry it. API tokens do not by default (`TOKEN_DEFAULT_SCOPES` in wazoo-api `src/lib/scopes.ts`), so the credential `PUT` returns 403 with one. Admin tokens are refused: the route needs a user uid. |
| World token                | a `wzw_` token with `data:write`    | Mint from `POST /v1/worlds/{worldId}/auth/tokens`. Today it gets `data:read` + `data:write`. If wazoo-api#219 (read-only default) has merged by then, request `data:write` explicitly.                                       |
| World id                   | `WORLD_ID` (the voice demo's `w_…`) | Same value the voice agent uses (wazoo-voice-agent `README.md`).                                                                                                                                                             |

The world must belong to the same user who stores the credential, since the
credential is per namespace (user uid).

## Steps

Set up a shell. `read -rs` keeps secrets out of history and off the screen.

```bash
API=https://api.wazoo.dev
DATA=https://data.wazoo.dev
read -rs WZP     # platform token (wzp_…, with users.write)
read -rs WT      # world token (wzw_…, with data:write)
read -r WORLD_ID # w_…
```

### 0. Read-only checks and baseline (Ethan runs this)

```bash
# The world is yours (200, not 404).
curl -sS "$API/v1/worlds/$WORLD_ID" -H "Authorization: Bearer $WZP" | jq '.world.id'

# Current embedding state; expect "unconfigured".
curl -sS "$DATA/worlds/$WORLD_ID" -H "Authorization: Bearer $WT" \
  | jq '{embeddingModel, embeddingStatus, embeddingStatusReason}'

# No credential yet; expect {"providers":[]}.
curl -sS "$API/v1/users/me/embedding-providers" -H "Authorization: Bearer $WZP"

# Baseline: the two queries #140 says miss today. Save the output.
for q in "who manages Ethan" "what is Worlds"; do
  jq -n --arg q "$q" '{query:$q, limit:5}' \
    | curl -sS -X POST "$DATA/worlds/$WORLD_ID/search" \
        -H "Authorization: Bearer $WT" -H "Content-Type: application/json" \
        --data-binary @- | tee -a before.json | jq '{mode, n: (.results|length)}'
done
```

Optional, since the Cloudflare account moved on 2026-12-09: confirm the index
exists and has a `world_id` metadata index, with
`wrangler vectorize get worlds-api-v1-metadata` and
`wrangler vectorize list-metadata-index worlds-api-v1-metadata` on the account
that serves `data.wazoo.dev`. Both are read-only.

### 1. Store the key (Ethan runs this)

The key goes in through stdin so it never sits in the command line.

```bash
read -rs OPENAI_KEY   # paste from the vault
jq -n --arg k "$OPENAI_KEY" '{apiKey:$k}' \
  | curl -sS -X PUT "$API/v1/users/me/embedding-providers/openai" \
      -H "Authorization: Bearer $WZP" -H "Content-Type: application/json" \
      --data-binary @- | jq '{provider, status, last4}'
unset OPENAI_KEY
```

Expect `status: "active"`. If you get:

- 503 `EMBEDDINGS_NOT_CONFIGURED`: the prod Worker has no usable KEK. Stop, and
  record it on worlds-api#268; the registry's "set" row is wrong.
- 403: the platform token lacks `users.write`. Use a console session token.
- 400 `INVALID_ARGUMENT`: the key must be 16 to 512 printable characters with no
  whitespace (wazoo-api `src/routes/embedding-providers/schemas.ts`).

### 2. Set the model (Ethan runs this)

```bash
curl -sS -X PATCH "$DATA/worlds/$WORLD_ID" \
  -H "Authorization: Bearer $WT" -H "Content-Type: application/json" \
  -d '{"embeddingModel":"openai/text-embedding-3-small"}' \
  | jq '{embeddingModel, embeddingStatus, embeddingStatusReason}'
```

Expect `embeddingStatus: "stale"`, reason `model_changed`. Search stays
keyword-only until step 3.

### 3. Reindex (Ethan runs this)

This is the step that spends the key.

```bash
curl -sS -X POST "$DATA/worlds/$WORLD_ID/reindex" -H "Authorization: Bearer $WT" \
  | tee reindex.json | jq '{status, chunkRowCount, vectorSync, continuation}'
```

Expect `status: "completed"`, `vectorSync.enabled: true`, and
`failedUpserts`, `embeddingFailures` both `0`. Other outcomes:

- `in_progress`: the world has more chunks than one window
  (`EMBEDDING_REINDEX_MAX_CHUNKS`, default 5,000). Call again until
  `completed`. The seeded demo graph is five projects, so one call should do.
- `completed_with_vector_errors`: read `vectorSync.errors`, then call again.
- `vectorSync.enabled: false`: nothing was embedded. Recheck steps 1 and 2.
- 502 `EMBEDDING_FAILED` or 429 `EMBEDDING_BUDGET_EXCEEDED`: see the reindex
  route description in worlds-api `src/routes/reindex/route.ts`.

## Check that it worked

```bash
# 1. Status is ready.
curl -sS "$DATA/worlds/$WORLD_ID" -H "Authorization: Bearer $WT" \
  | jq '{embeddingModel, embeddingStatus}'

# 2. Wait a minute or two for Vectorize, then rerun the baseline queries.
for q in "who manages Ethan" "what is Worlds"; do
  jq -n --arg q "$q" '{query:$q, limit:5}' \
    | curl -sS -X POST "$DATA/worlds/$WORLD_ID/search" \
        -H "Authorization: Bearer $WT" -H "Content-Type: application/json" \
        --data-binary @- | tee -a after.json \
    | jq '{mode, hits: [.results[] | {subject, scoreType, score}]}'
done
```

Done when:

- `embeddingStatus` is `ready`.
- Both queries return results with `mode` of `hybrid` or `semantic` and a
  `scoreType` of `rrf` or `cosine`. `keyword` after several minutes means no
  vector came back; `fallback` means the engine errored.
- `before.json` and `after.json` are posted on wazoo-api#140, then the voice
  demo rerun numbers (step 6 of #140).

Keep the output out of the issue if it ever shows anything but `last4` and
`fingerprint` for the credential.

## Roll back

Revoke the credential (Ethan runs this):

```bash
curl -sS -o /dev/null -w '%{http_code}\n' -X DELETE \
  "$API/v1/users/me/embedding-providers/openai" -H "Authorization: Bearer $WZP"
```

Expect 204. Effects, from the worlds-api route description in
`src/routes/embeddings/routes.ts`:

- Every world in your namespace on an `openai/…` model, not just the demo,
  reports `no_credential` and searches keyword-only. Rerun one search and check
  `mode: "keyword"` with status 200.
- Those worlds are marked stale. Storing a key again does not restore hybrid
  search; each world needs a fresh reindex.
- The world keeps its `embeddingModel`. It cannot be set back to the old
  default: the PATCH only accepts allowlisted ids.
- Vectors stay in Vectorize but are no longer queried.

To stop spend outright, also revoke or cap the key on OpenAI's side.

## Open questions

- **Prod KEK.** Only the registry says `EMBEDDING_KEK_V1` is set on prod; this
  runbook did not check it. Step 1 is the first real test.
- **Vectorize after the account move.** The index was last verified on
  2026-10-12, before the 2026-12-09 account move. Deploys would fail on a
  missing binding, so it likely exists, but that is not checked.
- **Which world.** No code names the Voice Agent Demo world; it is whatever
  `WORLD_ID` the demo uses. Confirm it is in Ethan's namespace (step 0).
- **Does the demo benefit?** wazoo-voice-agent's `retrieve()` sends one search
  per keyword token, up to six per turn, not the whole question
  (`voice-agent.mjs`). Hybrid helps token queries less than full sentences, and
  each search spends a query embed. Its README says `retrieve()` should change
  to a single hybrid query; that change is not part of this runbook.
- **Demo command.** #140 runs `node voice-agent.mjs question16.wav`; the README
  takes raw 16 kHz PCM files.
- **Overlap with worlds-api#268.** That issue runs the first production
  acceptance in a staff namespace. Running this first makes the demo world the
  first live hybrid world; decide whether #268 goes first.
