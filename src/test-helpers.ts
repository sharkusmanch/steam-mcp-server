import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { SteamClient } from "./steam-client.js";
import { createServer, type ServerOptions } from "./server.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type FakeSteam = Partial<Record<keyof SteamClient, (...args: any[]) => any>>;

export async function connectTestClient(fake: FakeSteam, options: Partial<ServerOptions> = {}) {
  const server = createServer(fake as unknown as SteamClient, {
    version: "0.0.0-test",
    defaultSteamId: "76561197960287930",
    ...options,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  async function callTool(name: string, args: Record<string, unknown> = {}) {
    const res = await client.callTool({ name, arguments: args });
    const content = (res.content ?? []) as Array<{ type: string; text?: string }>;
    const text = content.find((c) => c.type === "text")?.text ?? "";
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { isError: res.isError === true, text, json };
  }

  return {
    client,
    callTool,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}
