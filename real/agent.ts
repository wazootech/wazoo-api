import Anthropic, { APIError } from "@anthropic-ai/sdk";

/** One request may take this long. With one retry, it fits the test's limit. */
const TIME_LIMIT_MS = 120_000;

/**
 * askAgent gives a real model the MCP server and one question, and returns the
 * tools it called and what it answered.
 */
export async function askAgent(
  mcpUrl: string,
  token: string,
  question: string,
) {
  const client = new Anthropic({ timeout: TIME_LIMIT_MS, maxRetries: 1 });
  const message = await client.beta.messages
    .create({
      model: process.env.AGENT_MODEL ?? "claude-opus-5-6",
      max_tokens: 16_000,
      output_config: { effort: "low" },
      betas: ["mcp-client-2025-11-20", "server-side-fallback-2026-07-01"],
      fallbacks: "default",
      mcp_servers: [
        {
          type: "url",
          url: mcpUrl,
          name: "wazoo",
          authorization_token: token,
        },
      ],
      tools: [{ type: "mcp_toolset", mcp_server_name: "wazoo" }],
      messages: [{ role: "user", content: question }],
    })
    .catch((error: unknown) => {
      // The test's log is public. The SDK's error also holds the answer's
      // headers, which name our organization.
      const why = error instanceof APIError ? error.message : "no answer";
      throw new Error(
        `the model request failed: ${why.replaceAll(token, "[token]")}`,
      );
    });
  if (message.stop_reason !== "end_turn") {
    throw new Error(`the agent stopped with ${message.stop_reason}`);
  }
  let answer = "";
  const tools: string[] = [];
  for (const block of message.content) {
    if (block.type === "text") answer += block.text;
    if (block.type === "mcp_tool_use") tools.push(block.name);
  }
  return { answer, tools };
}
