#!/usr/bin/env node

import { createRequire } from "node:module";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SteamClient } from "./steam-client.js";
import { createServer } from "./server.js";

const apiKey = process.env.STEAM_API_KEY;
const defaultSteamId = process.env.STEAM_ID;

if (!apiKey) {
  console.error("Error: STEAM_API_KEY environment variable is required");
  process.exit(1);
}

// Report the published package version rather than a hardcoded one.
// Resolves to the package root from both src/ and dist/.
const { version } = createRequire(import.meta.url)("../package.json") as {
  version: string;
};

const server = createServer(new SteamClient({ apiKey }), { defaultSteamId, version });

// Start server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error("Server error:", error);
  process.exit(1);
});
