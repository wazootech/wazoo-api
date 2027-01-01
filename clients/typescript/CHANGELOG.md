# Release notes

## Unreleased

Breaking change for WorkOS callers ([#169](https://github.com/wazootech/wazoo-api/issues/169)).
Replace `POST /v1/auth/workos-session` with `POST /v1/auth/workos`.
In `@wazootech/client`, replace `createWorkosSession` and its `CreateWorkosSession*`
types with `mintWorkosSession` and `MintWorkosSession*`. The request body and
admin scope requirement are unchanged.
