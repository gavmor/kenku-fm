import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";

import { startStub } from "./stub.js";

const root = fileURLToPath(new URL("..", import.meta.url));
let stub: Awaited<ReturnType<typeof startStub>>;
let client: Client;

beforeAll(async () => {
  stub = await startStub((r) => ({
    body: r.url.endsWith("/state") ? { playing: false, volume: 0.7, track: null } : {},
  }));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", "tsx", "src/index.ts"],
    cwd: root,
    env: { ...(process.env as Record<string, string>), KENKU_FM_URL: stub.url },
    stderr: "pipe",
  });
  client = new Client({ name: "smoke", version: "0" });
  await client.connect(transport);
});

afterAll(async () => {
  await client?.close();
  await stub?.close();
});

it("starts over stdio and lists its tools", async () => {
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual([
    "get_status",
    "list_tracks",
    "play_track",
    "set_volume",
    "stop",
  ]);
});

it("invokes a tool through the real process against the stub API", async () => {
  const r = (await client.callTool({ name: "get_status", arguments: {} })) as {
    content: { text: string }[];
  };
  expect(JSON.parse(r.content[0].text)).toEqual({ playing: false, volume: 0.7, track: null });
  expect(stub.calls.at(-1)?.url).toBe("/v1/tabletopaudio/state");
});
