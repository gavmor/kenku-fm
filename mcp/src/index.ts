#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { KenkuClient, clientOptionsFromEnv } from "./client.js";
import { createServer } from "./server.js";

async function main() {
  const client = new KenkuClient(clientOptionsFromEnv());
  await createServer(client).connect(new StdioServerTransport());
  // stdout carries the protocol; log to stderr only.
  console.error("kenku-fm-mcp: ready on stdio");
}

main().catch((err) => {
  console.error("kenku-fm-mcp: fatal:", err);
  process.exit(1);
});
