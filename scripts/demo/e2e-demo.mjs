#!/usr/bin/env node
/**
 * End-to-end verification & demo driver for a running Kenku FM instance.
 *
 * Drives both the REST API (/v1/tabletopaudio/*, /v1/play/url, /v1/playlist/playback)
 * and the Streamable HTTP MCP server (/mcp) using the official @modelcontextprotocol/sdk
 * client, serving two real synthesized WAV tracks over loopback so Howler actually
 * loads, plays, and switches tracks without bypassing tabletopaudio.com's Referer check.
 */
import http from "node:http";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = process.env.KENKU_FM_URL || "http://127.0.0.1:3333";
const TOKEN = process.env.KENKU_FM_REMOTE_TOKEN || "";
const SHOT_DIR = process.env.SHOT_DIR || "";
const DISPLAY = process.env.SHOT_DISPLAY || "";
const XAUTH = process.env.SHOT_XAUTH || "";

function headers(extra = {}) {
  return TOKEN
    ? { ...extra, Authorization: `Bearer ${TOKEN}` }
    : { ...extra };
}

/** Generate a valid 16-bit mono PCM WAV buffer with a pure sine wave. */
function makeWav(freqHz, durationSec = 15, sampleRate = 22050) {
  const numSamples = sampleRate * durationSec;
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(
      Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 6000
    );
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

function capture(filename) {
  if (!SHOT_DIR || !DISPLAY) return;
  const out = `${SHOT_DIR}/${filename}`;
  const env = { ...process.env, DISPLAY };
  if (XAUTH) env.XAUTHORITY = XAUTH;
  execFileSync("import", ["-window", "root", out], { env });
  console.log(`[screenshot] saved ${out}`);
}

async function waitForServer(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/v1/tabletopaudio/state`, {
        headers: headers(),
      });
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for ${BASE}`);
}

async function waitForPlayerTrack(expectedTitle, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await fetch(`${BASE}/v1/playlist/playback`, {
      headers: headers(),
    });
    if (res.ok) {
      const pb = await res.json();
      if (
        pb.playing &&
        pb.track &&
        pb.track.title === expectedTitle &&
        pb.track.duration >= 10
      ) {
        return pb;
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for Howler to load "${expectedTitle}"`);
}

async function main() {
  const wavA = makeWav(220, 15);
  const wavB = makeWav(330, 15);
  const audioHits = [];

  const audioServer = http.createServer((req, res) => {
    audioHits.push(`${req.method} ${req.url}`);
    const body = req.url?.includes("spectral") ? wavB : wavA;
    res.writeHead(200, {
      "Content-Type": "audio/wav",
      "Content-Length": body.length,
      "Accept-Ranges": "bytes",
    });
    res.end(body);
  });

  await new Promise((resolve) => audioServer.listen(0, "127.0.0.1", resolve));
  const audioPort = audioServer.address().port;
  const trackAUrl = `http://127.0.0.1:${audioPort}/tavern-hearth.wav`;
  const trackBUrl = `http://127.0.0.1:${audioPort}/spectral-library.wav`;

  try {
    console.log(`=== 1. Waiting for Kenku FM remote server at ${BASE} ===`);
    await waitForServer();

    console.log("\n=== 2. GET /v1/tabletopaudio/state ===");
    const stateRes = await fetch(`${BASE}/v1/tabletopaudio/state`, {
      headers: headers(),
    });
    console.log(`HTTP ${stateRes.status}:`, await stateRes.text());

    console.log("\n=== 3. GET /v1/tabletopaudio/tracks?limit=5 ===");
    const tracksRes = await fetch(
      `${BASE}/v1/tabletopaudio/tracks?limit=5`,
      { headers: headers() }
    );
    const tracksBody = await tracksRes.text();
    console.log(`HTTP ${tracksRes.status}:`, tracksBody.slice(0, 600));

    console.log("\n=== 4. Play Track A via REST PUT /v1/play/url ===");
    const playARes = await fetch(`${BASE}/v1/play/url`, {
      method: "PUT",
      headers: headers({ "content-type": "application/json" }),
      body: JSON.stringify({ url: trackAUrl, title: "Tavern Hearth (Demo)" }),
    });
    console.log(`HTTP ${playARes.status}:`, await playARes.text());

    const pbA = await waitForPlayerTrack("Tavern Hearth (Demo)");
    console.log("Real Player view (Howler) confirmed Track A:", JSON.stringify(pbA));
    await new Promise((r) => setTimeout(r, 1500));
    const pbA2 = await (
      await fetch(`${BASE}/v1/playlist/playback`, { headers: headers() })
    ).json();
    console.log(
      `Howler playback progress check: ${pbA.track.progress}s -> ${pbA2.track?.progress}s (duration ${pbA2.track?.duration}s)`
    );
    capture("02-playing-via-rest.png");

    console.log("\n=== 5. Connect real MCP client to /mcp ===");
    const transport = new StreamableHTTPClientTransport(
      new URL(`${BASE}/mcp`),
      TOKEN ? { requestInit: { headers: headers() } } : undefined
    );
    const mcp = new Client({ name: "kenku-e2e-demo", version: "1.0.0" });
    await mcp.connect(transport);

    const { tools } = await mcp.listTools();
    console.log(
      "MCP tools:",
      tools.map((t) => t.name)
    );

    console.log("\n=== 6. MCP tabletop_search (query: 'library', limit: 3) ===");
    const searchRes = await mcp.callTool({
      name: "tabletop_search",
      arguments: { query: "library", limit: 3 },
    });
    console.log(
      `tabletop_search (isError=${Boolean(searchRes.isError)}):`,
      searchRes.content[0].text.slice(0, 500)
    );

    console.log("\n=== 7. MCP play_track without Referer opt-in (must refuse) ===");
    const blockedRes = await mcp.callTool({
      name: "play_track",
      arguments: { id: "tta:538" },
    });
    console.log(
      `play_track (isError=${Boolean(blockedRes.isError)}):`,
      blockedRes.content[0].text
    );

    console.log("\n=== 8. Switch to Track B via MCP play_url + set_volume(0.42) ===");
    const playBRes = await mcp.callTool({
      name: "play_url",
      arguments: { url: trackBUrl, title: "Spectral Library (Demo)" },
    });
    console.log("MCP play_url:", playBRes.content[0].text);

    const volRes = await mcp.callTool({
      name: "set_volume",
      arguments: { volume: 0.42 },
    });
    console.log("MCP set_volume:", volRes.content[0].text);

    const pbB = await waitForPlayerTrack("Spectral Library (Demo)");
    console.log("Real Player view (Howler) confirmed Track B:", JSON.stringify(pbB));
    await new Promise((r) => setTimeout(r, 1200));

    console.log("\n=== 9. MCP now_playing (service state + live Howler state) ===");
    const nowRes = await mcp.callTool({ name: "now_playing", arguments: {} });
    console.log("MCP now_playing:", nowRes.content[0].text);
    capture("03-switched-via-mcp.png");

    console.log("\n=== 10. MCP stop ===");
    const stopRes = await mcp.callTool({ name: "stop", arguments: {} });
    console.log("MCP stop:", stopRes.content[0].text);

    await mcp.close();
    console.log("\n=== Audio server requests received from Chromium/Howler ===");
    console.log(audioHits);
  } finally {
    audioServer.close();
  }
}

main().catch((err) => {
  console.error("E2E demo failed:", err);
  process.exit(1);
});
