/**
 * Run on a machine where https://adhahi.dz works (usually home PC).
 * Render bot sets QUOTAS_RELAY_URL=https://<your-tunnel>/quotas and RELAY_TOKEN (same value locally + on Render).
 */
require("dotenv").config({ path: require("path").resolve(__dirname, "..", ".env") });

const http = require("http");
const { execFile } = require("child_process");

const RELAY_TOKEN = process.env.RELAY_TOKEN;
const PORT = parseInt(process.env.RELAY_PORT || process.env.PORT || "8788", 10);
const UPSTREAM = "https://adhahi.dz/api/v1/public/wilaya-quotas";

if (!RELAY_TOKEN) {
  console.error("[relay] Missing RELAY_TOKEN in .env");
  process.exit(1);
}

function fetchUpstreamWithCurl() {
  return new Promise((resolve, reject) => {
    const args = [
      "-sS",
      "--connect-timeout", "15",
      "--max-time", "45",
      "--retry", "0",
      "-H", "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      "-H", "Accept: application/json",
      UPSTREAM,
    ];
    execFile("curl", args, { maxBuffer: 5 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const tail = (stderr || "").split("\n").filter(Boolean).slice(-1)[0] || err.message;
        return reject(new Error(tail));
      }
      resolve(stdout);
    });
  });
}

function authOk(req) {
  const auth = req.headers.authorization || "";
  const bearer = auth.replace(/^Bearer\s+/i, "").trim();
  const x = req.headers["x-relay-token"];
  return bearer === RELAY_TOKEN || x === RELAY_TOKEN;
}

http
  .createServer(async (req, res) => {
    if (req.method === "GET" && (req.url === "/health" || req.url === "/")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "adhahi-relay" }));
      return;
    }

    if (req.method === "GET" && req.url.startsWith("/quotas")) {
      if (!authOk(req)) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      try {
        const body = await fetchUpstreamWithCurl();
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=15",
        });
        res.end(body);
      } catch (e) {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String(e.message || e) }));
      }
      return;
    }

    res.writeHead(404);
    res.end();
  })
  .listen(PORT, "0.0.0.0", () => {
    console.log(`[relay] listening on http://0.0.0.0:${PORT}`);
    console.log(`[relay] quotas: GET /quotas with Authorization: Bearer <RELAY_TOKEN> or header X-Relay-Token`);
  });
