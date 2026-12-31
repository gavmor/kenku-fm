#!/usr/bin/env node
/**
 * Local stand-in for https://sounds.tabletopaudio.com used by the end-to-end demo.
 *
 * Why: the real host is hot-link protected (403 unless Referer is
 * tabletopaudio.com). We do not have the site owner's permission to send that
 * Referer, so the demo maps the hostname to this server (Chromium flag
 * --host-resolver-rules) and serves two generated sine tones. The app still
 * resolves tracks from the REAL catalog; only the mp3 bytes come from here.
 *
 * It emulates the real host's behaviour: 403 without
 * `Referer: https://tabletopaudio.com/`, 206 for Range requests.
 * Every request is logged as one JSON line to stdout.
 *
 * usage: node standin-server.js <port> <tmpdir>   (needs openssl + ffmpeg)
 */
const https = require("https");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const port = Number(process.argv[2] || 8443);
const dir = process.argv[3] || fs.mkdtempSync("/tmp/tta-standin-");
fs.mkdirSync(dir, { recursive: true });

const key = path.join(dir, "key.pem");
const cert = path.join(dir, "cert.pem");
if (!fs.existsSync(cert)) {
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=sounds.tabletopaudio.com"], { stdio: "ignore" });
}
const tones = { 0: 440, 1: 660 }; // even track numbers -> 440 Hz, odd -> 660 Hz
const files = {};
for (const [k, hz] of Object.entries(tones)) {
  const f = path.join(dir, `tone${hz}.mp3`);
  if (!fs.existsSync(f)) {
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", `sine=frequency=${hz}:duration=600`, "-b:a", "192k", f], { stdio: "ignore" });
  }
  files[k] = f;
}

https
  .createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    const log = (status, extra = {}) =>
      console.log(JSON.stringify({ t: new Date().toISOString(), method: req.method, url: req.url, referer: req.headers.referer || null, range: req.headers.range || null, status, ...extra }));
    if (req.headers.referer !== "https://tabletopaudio.com/") {
      res.writeHead(403).end("blocked (stand-in emulating hot-link protection)");
      return log(403);
    }
    log("request", { note: "received" });
    const n = Number((req.url.match(/^\/(\d+)_/) || [])[1]);
    if (!Number.isFinite(n)) {
      res.writeHead(404).end();
      return log(404);
    }
    const file = files[n % 2];
    const size = fs.statSync(file).size;
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
    let start = 0, end = size - 1, status = 200;
    const headers = { "Content-Type": "audio/mpeg", "Accept-Ranges": "bytes" };
    if (m) {
      start = m[1] ? Number(m[1]) : 0;
      end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      status = 206;
      headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
    }
    headers["Content-Length"] = end - start + 1;
    res.writeHead(status, headers);
    let sent = 0;
    res.on("close", () => log(status, { track: n, tone_hz: tones[n % 2], bytes_requested: end - start + 1, bytes_sent: sent }));
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file, { start, end }).on("data", (c) => (sent += c.length)).pipe(res);
  })
  .listen(port, "127.0.0.1", () => console.log(JSON.stringify({ listening: port, dir })));
