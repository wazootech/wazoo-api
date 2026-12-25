/** Control-plane steps: the test user, its worlds and the world token. */
import { secret } from "../lib/redact.mjs";
import { isWorldId } from "../lib/world-id.mjs";
import {
  apiRequest,
  assert,
  email,
  runId,
  state,
  worldNames,
} from "./client.mjs";

export async function ensureUser() {
  const response = await apiRequest(
    `/v1/users/me?email=${encodeURIComponent(email)}&ageConfirmed=true&country=US`,
    { allowStatus: [200, 201] },
  );
  state.userUid = response.body.user.uid;
  assert(response.body.user.email === email, "Test user email mismatch");
  return response;
}

export async function createWorld(worldName) {
  const response = await apiRequest("/v1/worlds", {
    method: "POST",
    body: {
      ownerEmail: email,
      displayName: `Health World ${worldName}`,
    },
  });
  const id = response.body.world?.id;
  assert(
    isWorldId(id),
    `World ${worldName} did not return a canonical ID`,
  );
  state.worldByName[worldName] = id;
  if (worldName === worldNames[0]) state.worldId = id;
  return response;
}

export async function createWorldToken() {
  const response = await apiRequest(
    `/v1/worlds/${state.worldId}/auth/tokens?email=${encodeURIComponent(email)}`,
    {
      method: "POST",
      body: { name: `health-${runId}` },
    },
  );
  state.worldTokenUid = response.body.token.uid;
  state.worldToken = secret(response.body.token.token);
  assert(state.worldToken?.startsWith("wzw_"), "World token was not returned");
  return response;
}

export async function revokeWorldToken() {
  if (!state.worldTokenUid) throw new Error("Missing world token uid");
  return apiRequest(
    `/v1/worlds/${state.worldId}/auth/tokens/${state.worldTokenUid}?email=${encodeURIComponent(email)}`,
    { method: "DELETE" },
  );
}

export async function deleteWorld(worldId) {
  return apiRequest(
    `/v1/worlds/${worldId}?email=${encodeURIComponent(email)}`,
    {
      method: "DELETE",
    },
  );
}

export async function undeleteWorld(worldId) {
  return apiRequest(
    `/v1/worlds/${worldId}/undelete?email=${encodeURIComponent(email)}`,
    { method: "POST" },
  );
}
