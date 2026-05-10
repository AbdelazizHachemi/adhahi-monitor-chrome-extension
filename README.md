# Adhahi Monitor

Monitor sheep booking availability on [adhahi.dz](https://adhahi.dz) via a **Chrome Extension** and a **Telegram Bot**.

**By Hachemi Abdelaziz** — [Instagram](https://www.instagram.com/abdelaziz__hachemi/)

---

## Chrome Extension

Real-time availability monitoring directly in your browser.

- Select your wilaya from a dropdown
- Background checks on an interval you choose (default **30 seconds** on Chrome 120+)
- Desktop notifications when booking opens
- Direct link to registration page

### Install

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** → select this folder

---

## Telegram Bot

Reach users on mobile — no PC or technical knowledge needed.

### Features

- `/start` — Welcome message and instructions
- `/wilaya` — Select your wilaya (paginated keyboard)
- `/status` — Check availability on-demand
- `/stop` — Stop notifications

### Architecture

- **Multi-transport API**: `curl` (primary) + Node.js `https` (fallback) with retries
- **Upstash Redis**: Persistent user subscriptions across restarts
- **PM2**: Auto-restart on crash, process management
- **Health endpoint**: `http://localhost:3847/health` for monitoring (default port; see below)

### Setup

```bash
cd bot
npm install
```

Create `.env` in the project root:

```env
TELEGRAM_BOT_TOKEN=your_bot_token
CHECK_INTERVAL_SECONDS=30
BOT_HEALTH_PORT=3847
ADHAHI_FETCH_TIMEOUT_SEC=45
# If adhahi.dz times out from your network or from the cloud, run a tiny relay at home and set:
# QUOTAS_RELAY_URL=http://YOUR_HOME_IP:8788/quotas
# RELAY_TOKEN=shared_secret
# Optional last resort (often rate-limited): ADHAHI_USE_JINA=1
UPSTASH_REDIS_REST_URL=your_redis_url
UPSTASH_REDIS_REST_TOKEN=your_redis_token
```

### Run

```bash
# Direct
cd bot && node index.js

# With PM2 (recommended)
pm2 start bot/ecosystem.config.js
pm2 save
```

**Ports:** the bot listens on **`3847`** by default so it does not collide with common local apps on port 3000. Set `BOT_HEALTH_PORT` or `HEALTH_PORT` to override. On PaaS hosts (Render, Railway, etc.) the platform usually sets `PORT`; that value is used when `BOT_HEALTH_PORT` / `HEALTH_PORT` are unset, so the health server still binds correctly in production.

**Telegram token:** set `TELEGRAM_BOT_TOKEN` only in the host’s environment (e.g. Render → **Environment**). Never commit it to Git. If it ever appears in logs or chat, revoke it in **@BotFather** and create a new token.

**Extension interval:** the popup uses `periodInMinutes: 0.5` for a 30-second alarm. That requires a recent Chrome (roughly **120+**); older Chrome may round alarms up to **1 minute**.

### Why local deployment?

The `adhahi.dz` server blocks requests from cloud datacenter IPs (Render, Railway, etc.). Running the bot locally uses your residential IP, which is not blocked.

### Trying cloud again (Algeria / other regions)

There is **no guarantee** that Algerian IP ranges are allowed; blocking is often **datacenter vs residential**, not country. Still worth trying:

| Provider | Notes |
|----------|--------|
| **[Cloud CERIST](https://cloud.cerist.dz/)** | Algeria-based academic/research cloud (VPS-style); not “free forever” but local infrastructure. |
| **[Octenium](https://octenium.com/)** | Promotes **free hosting for Algerian startups** (criteria apply); may be web-focused rather than long-running Node workers—check terms. |
| **Oracle Cloud Free Tier** | Always-free small VMs; exit IPs are still datacenter-class, so adhahi may still block—worth a quick `curl` test. |
| **Fly.io / Railway / Render** | Free tiers exist; you already saw timeouts/blocks from some paths. |

**Practical approach:** deploy the bot on any VPS, then from that machine run `curl -sS --max-time 20 https://adhahi.dz/api/v1/public/wilaya-quotas | head -c 200`. If you get JSON, you are good; if timeout or HTML error, that IP is blocked.

### Home relay (recommended when Render times out to adhahi.dz)

1. On your **home PC** (where `curl https://adhahi.dz/...` works), in the repo root create/update `.env` with a long random `RELAY_TOKEN` (same value you will set on Render).
2. Install and run the relay:

```bash
cd relay
npm install
npm start
```

By default it listens on **http://0.0.0.0:8788** — `GET /quotas` requires `Authorization: Bearer <RELAY_TOKEN>` or header **`X-Relay-Token: <RELAY_TOKEN>`**.

3. Expose it to the internet with **ngrok** (or Cloudflare Tunnel, etc.):

```bash
ngrok http 8788
```

4. On **Render**, set **`QUOTAS_RELAY_URL`** to the public HTTPS URL ending in `/quotas` (e.g. `https://abc123.ngrok-free.app/quotas`) and **`RELAY_TOKEN`** to the **same** secret. Redeploy the bot.

The bot already tries the relay **before** direct `adhahi.dz` calls. `render.yaml` includes **`WEB_CONCURRENCY=1`** to avoid duplicate Node workers spamming logs or Telegram.

---

## Chrome Web Store — shipping an update

1. **Zip the extension** (only store files: `manifest.json`, `background.js`, `popup.html`, `popup.js`, `icons/`, etc.—**not** `node_modules/`, `bot/`, `.env`).
2. Open [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole).
3. Select your extension → **Package** → **Upload new package** (or create a new item if first publish).
4. Bump **`version`** in `manifest.json` (already done for this release, e.g. `2.3`).
5. Update **store listing** if anything changed (description, screenshots, privacy policy URL).
6. Submit for review. Review time varies (often hours to a few days).

**Privacy policy:** the store requires a **public HTTPS URL** for the privacy policy (e.g. GitHub raw link or GitHub Pages to `PRIVACY_POLICY.md`).

---

## Privacy

- The Chrome extension stores settings locally in your browser
- The Telegram bot stores only your chat ID and selected wilaya in Redis
- No personal data is collected or shared
- Network requests go to `adhahi.dz`, `api.telegram.org`, and optionally your **relay** URL if configured
