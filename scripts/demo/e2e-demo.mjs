// End-to-end demo driver: HTTP API, WebSocket and MCP server against a RUNNING Kenku FM.
// usage: node scripts/demo/e2e-demo.mjs   (env KENKU_FM_URL, default http://127.0.0.1:3333)
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const WebSocket = require(path.join(root, "node_modules/ws"));
const sdk = path.join(root, "mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client");
const { Client } = await import(`${sdk}/index.js`);
const { StdioClientTransport } = await import(`${sdk}/stdio.js`);

const BASE = process.env.KENKU_FM_URL || "http://127.0.0.1:3333";
const A = "/v1/tabletopaudio";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const show = (v) => (typeof v === "string" ? v : JSON.stringify(v));
const out = (s = "") => console.log(s);

async function http(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  out(`$ curl -X ${method} ${BASE}${p}${body ? ` -d '${JSON.stringify(body)}'` : ""}`);
  out(`HTTP ${res.status}  ${show(json)}`);
  return { status: res.status, json };
}

async function waitFor(label, fn, ms = 15000) {
  const t0 = Date.now();
  for (;;) {
    const r = await fn();
    if (r) return r;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${label}`);
    await sleep(500);
  }
}

// WebSocket: collect pushed state frames for the whole run
const frames = [];
const ws = new WebSocket(BASE.replace("http", "ws") + A + "/ws");
ws.on("message", (m) => frames.push({ t: new Date().toISOString(), frame: JSON.parse(m) }));
await new Promise((r) => ws.on("open", r));

const failures = [];
const check = (name, ok, detail) => {
  out(`CHECK ${ok ? "PASS" : "FAIL"}: ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures.push(name);
};

async function playback() {
  return (await fetch(BASE + "/v1/playlist/playback")).json();
}

// ---- Part 1: raw HTTP API -------------------------------------------------
out("## Part 1 — HTTP API");
out("\n### 1.1 idle state"); const idle = await http("GET", A + "/state");
check("idle before play", idle.json.playing === false && idle.json.track === null);

out("\n### 1.2 list tracks (real catalog from tabletopaudio.com)");
const list = await http("GET", `${A}/tracks?limit=2`);
check("catalog has many tracks", list.json.total > 400, `total=${list.json.total}`);
const q = await http("GET", `${A}/tracks?q=wildwood`);
const trackA = q.json.tracks[0];
const trackB = (await http("GET", `${A}/tracks?q=spectral`)).json.tracks[0];
check("found track A and B", !!trackA && !!trackB, `${trackA?.id} / ${trackB?.id}`);

out(`\n### 1.3 play track A (${trackA.name})`);
const playA = await http("POST", A + "/play", { id: trackA.id });
check("play A -> state.playing with track A", playA.json.playing === true && playA.json.track?.id === trackA.id);
const pbA = await waitFor("player playing A", async () => {
  const pb = await playback();
  return pb.playing && pb.track ? pb : null;
});
out(`player /v1/playlist/playback: ${show(pbA)}`);
check("kenku player is playing the A stream", /sounds\.tabletopaudio\.com/.test(pbA.track?.url || "") || /Wildwood/i.test(pbA.track?.title || ""), pbA.track?.title);
await sleep(3000);
const pbA2 = await playback();
out(`3 s later: ${show(pbA2)}`);
check("A progress advancing (audio is being consumed)", pbA2.track.progress > pbA.track.progress, `${pbA.track.progress} -> ${pbA2.track.progress}`);

out(`\n### 1.4 switch to track B (${trackB.name}) by name`);
const playB = await http("POST", A + "/play", { name: trackB.name });
check("state switched to B", playB.json.track?.id === trackB.id);
const pbB = await waitFor("player playing B", async () => {
  const pb = await playback();
  return pb.playing && pb.track && pb.track.title !== pbA.track.title ? pb : null;
});
out(`player /v1/playlist/playback: ${show(pbB)}`);
check("player now on B, not A", pbB.track.title !== pbA.track.title, pbB.track.title);

out("\n### 1.5 volume, stop");
const vol = await http("PUT", A + "/volume", { volume: 0.4 });
check("volume 0.4 accepted", vol.json.volume === 0.4);
const pbV = await waitFor("player volume", async () => { const pb = await playback(); return Math.abs(pb.volume - 0.4) < 0.01 ? pb : null; });
out(`player volume now: ${pbV.volume}`);
check("player volume follows", true, `player.volume=${pbV.volume}`);
await http("PUT", A + "/volume", { volume: 7 }).then((r) => check("out-of-range volume -> 400", r.status === 400));
await http("POST", A + "/play", { name: "no such track xyzzy" }).then((r) => check("unknown track -> 404", r.status === 404));
const stop = await http("POST", A + "/stop");
check("stop -> not playing", stop.json.playing === false && stop.json.track === null);
const pbS = await waitFor("player stopped", async () => { const pb = await playback(); return !pb.playing ? pb : null; });
out(`player after stop: ${show(pbS)}`);

// ---- Part 2: MCP server ---------------------------------------------------
out("\n## Part 2 — MCP server (stdio, node mcp/dist/index.js)");
const client = new Client({ name: "demo-client", version: "0.0.0" });
await client.connect(new StdioClientTransport({
  command: "node", args: [path.join(root, "mcp/dist/index.js")],
  env: { ...process.env, KENKU_FM_URL: BASE },
}));
const tools = await client.listTools();
out(`tools/list -> ${tools.tools.map((t) => t.name).join(", ")}`);
check("5 tools", tools.tools.length === 5);
async function tool(name, args = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content.map((c) => c.text).join("");
  out(`tools/call ${name} ${show(args)} -> isError=${!!r.isError} ${text}`);
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { isError: !!r.isError, json };
}
out("\n### 2.1 list_tracks");
const mq = await tool("list_tracks", { query: "inner core", limit: 3 });
const mA = mq.json.tracks[0];
const mB = (await tool("list_tracks", { query: "bubbling pools", limit: 1 })).json.tracks[0];
check("MCP list_tracks finds A and B", !!mA && !!mB, `${mA?.id} / ${mB?.id}`);
out(`\n### 2.2 play_track A (${mA.name})`);
const mpA = await tool("play_track", { id: mA.id });
check("MCP play A", !mpA.isError && mpA.json.track?.id === mA.id);
const mpbA = await waitFor("player playing MCP A", async () => { const pb = await playback(); return pb.playing && pb.track ? pb : null; });
out(`player: ${show(mpbA)}`);
out(`\n### 2.3 get_status`);
const st = await tool("get_status");
check("MCP get_status shows A", st.json.playing && st.json.track?.id === mA.id);
out(`\n### 2.4 switch: play_track B (${mB.name})`);
const mpB = await tool("play_track", { name: mB.name });
check("MCP switched to B", !mpB.isError && mpB.json.track?.id === mB.id);
const mpbB = await waitFor("player on MCP B", async () => { const pb = await playback(); return pb.playing && pb.track && pb.track.title !== mpbA.track.title ? pb : null; });
out(`player: ${show(mpbB)}`);
check("player title changed A -> B", mpbB.track.title !== mpbA.track.title, `${mpbA.track.title} -> ${mpbB.track.title}`);
out(`\n### 2.5 set_volume, error path, stop`);
const mv = await tool("set_volume", { volume: 0.25 });
check("MCP set_volume", !mv.isError && mv.json.volume === 0.25);
const mbad = await tool("play_track", { name: "no such track xyzzy" });
check("MCP unknown track -> isError", mbad.isError);
const ms = await tool("stop");
check("MCP stop", !ms.isError && ms.json.playing === false);
const fin = await tool("get_status");
check("MCP final status idle", fin.json.playing === false && fin.json.track === null);
await client.close();

// ---- WebSocket frames -----------------------------------------------------
await sleep(500);
ws.close();
out("\n## WebSocket state pushes seen by one connected client (/v1/tabletopaudio/ws)");
for (const f of frames) out(`${f.t} ${show(f.frame)}`);
const states = frames.filter((f) => f.frame.type === "state").map((f) => f.frame.state.track?.id ?? null);
check("WS saw both HTTP and MCP track changes", [trackA.id, trackB.id, mA.id, mB.id].every((id) => states.includes(id)));

out(`\n${failures.length ? "FAILED: " + failures.join("; ") : "ALL CHECKS PASSED"}`);
process.exit(failures.length ? 1 : 0);
