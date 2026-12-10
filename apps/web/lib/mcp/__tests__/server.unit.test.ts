import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createMcpServer } from "../server";

describe("MCP tool discovery", () => {
  it("advertises OAuth for every ChatGPT-visible tool", async () => {
    const server = createMcpServer({
      userId: "owner",
      accountId: "account",
      role: "owner",
      traceId: "trace",
      client: "chatgpt",
    });
    const client = new Client({ name: "chatgpt-test", version: "1" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    try {
      await client.connect(clientTransport);
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(101);
      for (const tool of tools) {
        expect(tool._meta?.securitySchemes).toEqual([{ type: "oauth2", scopes: ["mcp"] }]);
      }
    } finally {
      await client.close();
      await server.close();
    }
  });
});
