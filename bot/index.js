require("dotenv").config({ path: require("path").resolve(__dirname, "..", ".env") });

const TelegramBot = require("node-telegram-bot-api");
const { execFile } = require("child_process");
const https = require("https");
const http = require("http");
const { URL } = require("url");
const { Redis } = require("@upstash/redis");
const { WILAYAS } = require("./wilayas");

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!TOKEN) { console.error("Missing TELEGRAM_BOT_TOKEN"); process.exit(1); }

/** Never log raw token (Render logs are not private). */
function redactSecrets(line) {
  let s = String(line);
  if (TOKEN.length > 8) s = s.split(TOKEN).join("<BOT_TOKEN>");
  return s.replace(/\d{6,}:[A-Za-z0-9_-]{25,}/g, "<BOT_TOKEN>");
}

function safeLogErr(prefix, err) {
  const msg = err && err.message ? err.message : String(err);
  console.error(prefix, redactSecrets(msg).slice(0, 400));
}

process.on("unhandledRejection", (reason) => {
  const text = reason instanceof Error ? reason.message : String(reason);
  console.error("[Bot] unhandledRejection:", redactSecrets(text).slice(0, 400));
});
process.on("uncaughtException", (err) => {
  console.error("[Bot] uncaughtException:", redactSecrets(err.message || String(err)).slice(0, 400));
});

let last401LogAt = 0;
const LOG_401_INTERVAL_MS = 5 * 60 * 1000;

const CHECK_INTERVAL = (parseInt(process.env.CHECK_INTERVAL_SECONDS, 10) || 30) * 1000;
const API_URL = "https://adhahi.dz/api/v1/public/wilaya-quotas";
const FETCH_TIMEOUT_SEC = Math.min(
  120,
  Math.max(12, parseInt(process.env.ADHAHI_FETCH_TIMEOUT_SEC || "45", 10)),
);
const FETCH_TIMEOUT_MS = FETCH_TIMEOUT_SEC * 1000;
let lastApiFailureLogAt = 0;
const API_FAILURE_LOG_INTERVAL_MS = 120_000;
const WILAYAS_PER_PAGE = 10;
/** Telegram inline button text max ~64 chars; LTR mark fixes RTL clients hiding "code — name". */
function wilayaButtonLabel(w) {
  const raw = `${w.code} — ${w.name}`;
  return raw.length <= 64 ? `\u200E${raw}` : `\u200E${w.code}`;
}
const NOTIFY_COOLDOWN = 5 * 60 * 1000; // 5 min between repeated notifications

// ─── Redis persistence ──────────────────────────────────────────────
let redis = null;
try {
  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
    redis = new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN,
    });
    console.log("[Redis] Connected to Upstash");
  }
} catch (e) {
  console.warn("[Redis] Init failed, using in-memory only:", e.message);
}

const users = new Map(); // chatId -> { wilayaCode, wilayaName, active, lastNotified }

async function loadUsers() {
  if (!redis) return;
  try {
    const data = await redis.get("adhahi_users");
    if (data && typeof data === "object") {
      for (const [k, v] of Object.entries(data)) {
        users.set(Number(k), v);
      }
      console.log(`[Redis] Loaded ${users.size} users`);
    }
  } catch (e) {
    console.warn("[Redis] Load failed:", e.message);
  }
}

async function saveUsers() {
  if (!redis) return;
  try {
    const obj = {};
    users.forEach((v, k) => { obj[k] = v; });
    await redis.set("adhahi_users", obj);
  } catch (e) {
    console.warn("[Redis] Save failed:", e.message);
  }
}

// ─── API fetching (multi-transport, resilient) ──────────────────────
function shortErr(e) {
  let m = (e && e.message) ? e.message : String(e);
  m = m.replace(/\s+/g, " ").trim();
  return m.length > 160 ? `${m.slice(0, 157)}…` : m;
}

/** Optional home relay (residential IP): QUOTAS_RELAY_URL + RELAY_TOKEN */
function fetchJsonHttp(urlStr, opts = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(urlStr);
    } catch (e) {
      return reject(e);
    }
    const isHttps = u.protocol === "https:";
    const lib = isHttps ? https : http;
    const headers = {
      Accept: "application/json",
      "User-Agent": "adhahi-bot/1",
      ...(opts.bearer
        ? {
            Authorization: `Bearer ${opts.bearer}`,
            "X-Relay-Token": opts.bearer,
          }
        : {}),
    };
    const reqOpts = {
      hostname: u.hostname,
      port: u.port || (isHttps ? 443 : 80),
      path: `${u.pathname}${u.search}`,
      method: "GET",
      headers,
      timeout: FETCH_TIMEOUT_MS,
      ...(isHttps ? { insecureHTTPParser: true } : {}),
    };
    const req = lib.request(reqOpts, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(new Error(`relay parse: ${body.slice(0, 120)}`));
        }
      });
    });
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("http timeout"));
    });
    req.end();
  });
}

function fetchWithCurl(url, timeoutSec = FETCH_TIMEOUT_SEC) {
  return new Promise((resolve, reject) => {
    const connectT = Math.min(20, Math.max(8, Math.floor(timeoutSec / 2)));
    const args = [
      "-sS",
      "--connect-timeout", String(connectT),
      "--max-time", String(timeoutSec),
      "--retry", "0",
      "-H", "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      "-H", "Accept: application/json",
      url,
    ];
    execFile("curl", args, { maxBuffer: 5 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const tail = (stderr || "").split("\n").filter(Boolean).slice(-1)[0] || err.message;
        return reject(new Error(`curl: ${tail}`));
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (e) {
        reject(new Error(`curl parse: ${stdout.substring(0, 200)}`));
      }
    });
  });
}

function fetchWithNodeHttps(url, timeoutMs = FETCH_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { insecureHTTPParser: true, timeout: timeoutMs }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(new Error(`https parse: ${body.substring(0, 200)}`));
        }
      });
    });
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("https timeout"));
    });
    req.end();
  });
}

/** Last resort: fetches via r.jina.ai (set ADHAHI_USE_JINA=1). Unreliable; may rate-limit. */
function fetchWithJinaProxy(targetHttpsUrl) {
  const jinaUrl = `https://r.jina.ai/${targetHttpsUrl}`;
  return fetchWithNodeHttps(jinaUrl, FETCH_TIMEOUT_MS);
}

function listToMap(list) {
  if (!Array.isArray(list)) throw new Error("Response is not an array");
  const map = {};
  for (const w of list) {
    const code = String(w.wilayaCode || w.code || "").padStart(2, "0");
    if (code) {
      map[code] = {
        available: Boolean(w.available),
        nameAr: w.wilayaNameAr || w.nameAr || "",
        nameFr: w.wilayaNameFr || w.nameFr || "",
      };
    }
  }
  return map;
}

async function fetchAvailabilityMap() {
  const transports = [];
  const relay = process.env.QUOTAS_RELAY_URL;
  if (relay) {
    transports.push({
      name: "relay",
      fn: () => fetchJsonHttp(relay, { bearer: process.env.RELAY_TOKEN || undefined }),
    });
  }
  transports.push(
    { name: "curl-direct", fn: () => fetchWithCurl(API_URL) },
    { name: "node-https-direct", fn: () => fetchWithNodeHttps(API_URL) },
  );
  if (process.env.ADHAHI_USE_JINA === "1") {
    transports.push({ name: "jina-proxy", fn: () => fetchWithJinaProxy(API_URL) });
  }

  const errors = [];
  let used = null;
  for (const t of transports) {
    try {
      const list = await t.fn();
      const map = listToMap(list);
      used = t.name;
      if (errors.length) {
        console.log(`[API] OK via ${used} (after ${errors.length} failed transport(s))`);
      }
      return map;
    } catch (e) {
      errors.push(`${t.name}: ${shortErr(e)}`);
    }
  }

  const now = Date.now();
  if (now - lastApiFailureLogAt >= API_FAILURE_LOG_INTERVAL_MS) {
    lastApiFailureLogAt = now;
    console.warn(
      `[API] All transports failed (pid ${process.pid}; next summary in 2min). ` +
      errors.join(" · ") +
      (relay ? "" : " · Tip: run relay/ at home + ngrok, set QUOTAS_RELAY_URL on Render."),
    );
  }
  return null;
}

// ─── Telegram bot setup ─────────────────────────────────────────────
const bot = new TelegramBot(TOKEN, {
  polling: {
    autoStart: true,
    interval: 1000,
    params: { timeout: 30 },
  },
});

bot.on("polling_error", (err) => {
  const msg = err.message || "";
  if (msg.includes("409 Conflict")) {
    console.error("[Bot] Another instance is running with this token! Stop it first.");
    return;
  }
  if (msg.includes("ETELEGRAM: 401") || msg.includes("401 Unauthorized")) {
    const now = Date.now();
    if (now - last401LogAt >= LOG_401_INTERVAL_MS) {
      last401LogAt = now;
      console.error(
        "[Bot] Telegram 401 Unauthorized — TELEGRAM_BOT_TOKEN on this server is wrong, revoked, or has a typo. " +
        "Update it in Render → Environment (no quotes/spaces), redeploy, and revoke the old token in @BotFather if it leaked.",
      );
    }
    return;
  }
  console.error("[Bot] Polling error:", redactSecrets(msg).substring(0, 200));
});

// Commands from the Telegram menu are sent as /cmd@BotUsername — match that.
const RE_START = /^\/start(?:@\w+)?(?:\s|$)/i;
const RE_WILAYA = /^\/wilaya(?:@\w+)?(?:\s|$)/i;
const RE_STATUS = /^\/status(?:@\w+)?(?:\s|$)/i;
const RE_STOP = /^\/stop(?:@\w+)?(?:\s|$)/i;

bot.setMyCommands([
  { command: "start", description: "بدء وشرح البوت" },
  { command: "wilaya", description: "اختيار الولاية (أزرار)" },
  { command: "status", description: "حالة الحجز الآن" },
  { command: "stop", description: "إيقاف التنبيهات" },
]).catch((e) => safeLogErr("[Bot] setMyCommands failed:", e));

// ─── Commands ───────────────────────────────────────────────────────

bot.onText(RE_START, (msg) => {
  const chatId = msg.chat.id;
  const text =
    "🐑 *مرحباً بك في بوت الأضاحي*\n\n" +
    "هذا البوت يراقب توفر الحجز في موقع adhahi.dz ويُعلمك فور توفره.\n\n" +
    "📌 *الأوامر:*\n" +
    "/wilaya — إعادة عرض قائمة الولايات\n" +
    "/status — تحقق من الحالة الآن\n" +
    "/stop — أوقف التنبيهات\n\n" +
    "👇 *اختر ولايتك من الأزرار أسفل هذه الرسالة* (مرّر للأسفل إن لزم).";
  const kb = buildWilayaKeyboard(0);
  bot.sendMessage(chatId, text, {
    parse_mode: "Markdown",
    reply_markup: kb.reply_markup,
  }).catch((e) => {
    safeLogErr("[Bot] /start send failed:", e);
    bot.sendMessage(chatId, "مرحباً! استخدم /wilaya لعرض قائمة الولايات.");
  });
});

function buildWilayaKeyboard(page = 0) {
  const start = page * WILAYAS_PER_PAGE;
  const slice = WILAYAS.slice(start, start + WILAYAS_PER_PAGE);
  const rows = [];

  // Two columns: easier to read on phones than three cramped Arabic labels
  for (let i = 0; i < slice.length; i += 2) {
    const pair = slice.slice(i, i + 2).map((w) => ({
      text: wilayaButtonLabel(w),
      callback_data: `w:${w.code}`,
    }));
    rows.push(pair);
  }

  const nav = [];
  if (page > 0) nav.push({ text: "⬅️ السابق", callback_data: `p:${page - 1}` });
  if (start + WILAYAS_PER_PAGE < WILAYAS.length) nav.push({ text: "التالي ➡️", callback_data: `p:${page + 1}` });
  if (nav.length) rows.push(nav);

  return { reply_markup: { inline_keyboard: rows } };
}

async function sendWilayaPicker(chatId) {
  const text = "🏠 اختر ولايتك من الأزرار أدناه (مرّر للأسفل إن لزم):";
  const kb = buildWilayaKeyboard(0);
  try {
    await bot.sendMessage(chatId, text, kb);
  } catch (e) {
    safeLogErr("[Bot] sendWilayaPicker failed:", e);
    const detail = (e.response && e.response.body && e.response.body.description) || e.message || "";
    await bot.sendMessage(chatId,
      "تعذر عرض قائمة الأزرار. جرّب من محادثة خاصة مع البوت (ليس مجموعة) أو حدّث تيليجرام.\n" +
      `تفاصيل: ${redactSecrets(String(detail)).slice(0, 200)}`
    );
  }
}

bot.onText(RE_WILAYA, (msg) => {
  sendWilayaPicker(msg.chat.id);
});

bot.on("callback_query", async (query) => {
  const chatId = query.message.chat.id;
  const data = query.data;

  if (data.startsWith("p:")) {
    const page = parseInt(data.slice(2), 10);
    if (!Number.isFinite(page) || page < 0) {
      await bot.answerCallbackQuery(query.id);
      return;
    }
    const body = "🏠 اختر ولايتك من الأزرار أدناه (مرّر للأسفل إن لزم):";
    try {
      await bot.editMessageText(body, {
        chat_id: chatId,
        message_id: query.message.message_id,
        ...buildWilayaKeyboard(page),
      });
    } catch (e) {
      console.warn("[Bot] editMessageText (page):", redactSecrets(e.message || String(e)));
    }
    await bot.answerCallbackQuery(query.id);
    return;
  }

  if (data.startsWith("w:")) {
    const code = data.split(":")[1];
    const wilaya = WILAYAS.find((w) => w.code === code);
    if (!wilaya) return bot.answerCallbackQuery(query.id, { text: "خطأ" });

    users.set(chatId, {
      wilayaCode: wilaya.code,
      wilayaName: wilaya.name,
      active: true,
      lastNotified: 0,
    });
    await saveUsers();

    await bot.editMessageText(
      `✅ تم اختيار: *${wilaya.code} - ${wilaya.name}*\n\n` +
      "سأراقب الحالة وأُعلمك فور توفر الحجز 🔔\n" +
      "استخدم /status للتحقق يدوياً",
      { chat_id: chatId, message_id: query.message.message_id, parse_mode: "Markdown" }
    );
    await bot.answerCallbackQuery(query.id, { text: `✅ ${wilaya.name}` });
    return;
  }
});

bot.onText(RE_STATUS, async (msg) => {
  const chatId = msg.chat.id;
  const user = users.get(chatId);

  if (!user || !user.wilayaCode) {
    return bot.sendMessage(chatId, "⚠️ لم تختر ولاية بعد.\nاستخدم /wilaya لاختيار ولايتك.");
  }

  await bot.sendMessage(chatId, "⏳ جاري التحقق...");

  const map = await fetchAvailabilityMap();
  if (!map) {
    return bot.sendMessage(chatId,
      "❌ تعذر الاتصال بالموقع حالياً.\n" +
      "قد يكون الموقع معطل. سأستمر بالمحاولة تلقائياً."
    );
  }

  const info = map[user.wilayaCode];
  if (!info) {
    return bot.sendMessage(chatId, `⚠️ لم أجد بيانات للولاية ${user.wilayaCode}.`);
  }

  const status = info.available
    ? "✅ *الحجز متوفر!*\n\n🔗 سجّل الآن: https://adhahi.dz/register"
    : "❌ *الحجز غير متوفر حالياً*\n\nسأُعلمك فور توفره.";

  await bot.sendMessage(chatId,
    `📊 *حالة ${user.wilayaCode} - ${user.wilayaName}*\n\n${status}`,
    { parse_mode: "Markdown" }
  );
});

bot.onText(RE_STOP, async (msg) => {
  const chatId = msg.chat.id;
  const user = users.get(chatId);
  if (user) {
    user.active = false;
    await saveUsers();
  }
  bot.sendMessage(chatId, "🔕 تم إيقاف التنبيهات.\nاستخدم /wilaya لإعادة التفعيل.");
});

// ─── Monitoring loop ────────────────────────────────────────────────
let lastApiMap = null;
let lastApiSuccess = null;
let consecutiveFailures = 0;

async function monitorLoop() {
  const map = await fetchAvailabilityMap();

  if (!map) {
    consecutiveFailures++;
    if (consecutiveFailures % 10 === 0) {
      console.warn(`[Monitor] ${consecutiveFailures} consecutive API failures`);
    }
    return;
  }

  consecutiveFailures = 0;
  lastApiMap = map;
  lastApiSuccess = new Date();

  const now = Date.now();
  for (const [chatId, user] of users) {
    if (!user.active || !user.wilayaCode) continue;

    const info = map[user.wilayaCode];
    if (!info || !info.available) continue;

    if (now - (user.lastNotified || 0) < NOTIFY_COOLDOWN) continue;

    try {
      await bot.sendMessage(chatId,
        `🎉 *الحجز متوفر في ${user.wilayaCode} - ${user.wilayaName}!*\n\n` +
        "⚡ سارع بالتسجيل الآن:\nhttps://adhahi.dz/register\n\n" +
        "استخدم /stop لإيقاف التنبيهات",
        { parse_mode: "Markdown" }
      );
      user.lastNotified = now;
      await saveUsers();
    } catch (e) {
      console.warn(`[Notify] Failed for ${chatId}:`, redactSecrets(e.message || String(e)));
      if (e.message && e.message.includes("403")) {
        user.active = false;
        await saveUsers();
      }
    }
  }
}

// ─── Health server (for monitoring) ─────────────────────────────────
const PORT = parseInt(
  process.env.BOT_HEALTH_PORT ||
    process.env.HEALTH_PORT ||
    process.env.PORT ||
    "3847",
  10,
);
http.createServer((req, res) => {
  if (req.url === "/health" || req.url === "/") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      status: "running",
      users: users.size,
      activeUsers: [...users.values()].filter((u) => u.active).length,
      lastApiSuccess,
      consecutiveFailures,
      uptime: process.uptime(),
    }));
  } else {
    res.writeHead(404);
    res.end();
  }
}).listen(PORT, () => console.log(`[Health] http://localhost:${PORT}/health`));

// ─── Start ──────────────────────────────────────────────────────────
(async () => {
  await loadUsers();
  console.log(`[Bot] Started | Checking every ${CHECK_INTERVAL / 1000}s | ${users.size} users loaded`);

  monitorLoop();
  setInterval(monitorLoop, CHECK_INTERVAL);
})();
