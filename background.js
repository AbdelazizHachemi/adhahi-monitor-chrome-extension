// =====================================================
// Adhahi.dz Monitor — Background Service Worker v2
// Strategy: open a real tab, inject content script,
// read the DOM directly → no CORS, no auth issues.
// =====================================================

const CHECK_ALARM_NAME = "adhahi-check";
const SITE_URL = "https://adhahi.dz/register";
const API_URL = "https://adhahi.dz/api/v1/public/wilaya-quotas";

// ─── Startup ─────────────────────────────────────────
chrome.runtime.onInstalled.addListener(async () => {
  await initDefaults();
  scheduleAlarm();
});
chrome.runtime.onStartup.addListener(async () => {
  await initDefaults();
  scheduleAlarm();
});

async function initDefaults() {
  const d = await chrome.storage.local.get([
    "intervalMinutes",
    "enabled",
    "wilayaName",
    "wilayaCode",
  ]);
  const updates = {};
  if (d.intervalMinutes === undefined) updates.intervalMinutes = 0.5;
  if (d.enabled === undefined) updates.enabled = true;
  if (!d.wilayaName) updates.wilayaName = "سيدي بلعباس";
  if (!d.wilayaCode) updates.wilayaCode = "22";
  if (Object.keys(updates).length) {
    await chrome.storage.local.set(updates);
  }
}

// ─── Alarm ────────────────────────────────────────────
async function scheduleAlarm() {
  const { intervalMinutes: rawIv, enabled = true } =
    await chrome.storage.local.get(["intervalMinutes", "enabled"]);
  let intervalMinutes = Number(rawIv);
  if (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0) intervalMinutes = 0.5;
  await chrome.alarms.clear(CHECK_ALARM_NAME);
  if (enabled) {
    chrome.alarms.create(CHECK_ALARM_NAME, {
      delayInMinutes: 0.05,
      periodInMinutes: intervalMinutes,
    });
  }
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === CHECK_ALARM_NAME) await runCheck();
});

// ─── Messages from popup ──────────────────────────────
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.action === "reschedule") {
    scheduleAlarm().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.action === "checkNow") {
    runCheck().then((r) => sendResponse(r));
    return true;
  }
});

// ─── Core check: open tab, inject script, read DOM ───
async function runCheck() {
  const { wilayaName = "سيدي بلعباس", wilayaCode = "22" } =
    await chrome.storage.local.get(["wilayaName", "wilayaCode"]);
  const result = {
    available: false,
    method: "API + DOM fallback",
    error: null,
    timestamp: Date.now(),
    detail: "",
  };

  try {
    // 0) Primary source: public API (most reliable and fast).
    const apiData = await checkAvailabilityViaApi(wilayaName, wilayaCode);
    if (apiData && apiData.available !== null) {
      result.available = apiData.available === true;
      result.method = "public API";
      result.detail = apiData.detail || "";
      result.error = apiData.error || null;
      await saveStatus(result);
      if (result.available) sendNotification(false, wilayaName);
      return result;
    }

    // 1. Try to reuse an existing adhahi.dz tab
    const existingTabs = await chrome.tabs.query({
      url: "https://adhahi.dz/*",
    });
    let tab = existingTabs[0] || null;
    let weOpenedTab = false;

    if (!tab) {
      // 2. Open a new background tab (not active, user won't notice)
      tab = await chrome.tabs.create({ url: SITE_URL, active: false });
      weOpenedTab = true;
    } else {
      // Reused tab might be on a non-register page or stale screen.
      await chrome.tabs.update(tab.id, { url: SITE_URL });
    }
    // Always wait for page load and hydration before reading.
    await waitForTabLoad(tab.id);
    await sleep(5000);

    // 3. Inject our reader script into the page
    const [injectionResult] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: readAvailabilityFromPage,
      args: [wilayaName, wilayaCode],
    });

    // 4. Close only tabs we opened ourselves
    if (weOpenedTab) {
      await chrome.tabs.remove(tab.id).catch(() => {});
    }

    const data = injectionResult?.result;
    if (data) {
      result.available = data.available === true;
      result.detail = data.detail || "";
      result.error =
        data.available === null
          ? data.detail || "غير محدد"
          : data.error || null;
      if (data.available === null) result.available = false;
    } else {
      result.error = "لم يُعَد أي نتيجة من الصفحة";
    }
  } catch (e) {
    result.error = `خطأ: ${e.message}`;
  }

  await saveStatus(result);
  if (result.available) sendNotification(false, wilayaName);
  return result;
}

async function checkAvailabilityViaApi(targetWilaya, targetCode) {
  try {
    const code = (targetCode || "").toString().trim();
    const res = await fetchJsonWithTimeout(API_URL, 12000, 2);
    if (!res.ok) {
      return { available: null, detail: "", error: `API ${res.status}` };
    }
    const list = res.json;
    if (!Array.isArray(list) || !list.length) {
      return { available: null, detail: "", error: "API empty response" };
    }

    // Match by code first (handles Arabic spelling differences).
    const match = list.find((item) => {
      const itemCode = (item?.wilayaCode || "").toString().trim();
      return itemCode === code || String(Number(itemCode)) === String(Number(code));
    });

    if (!match) {
      return {
        available: null,
        detail: "",
        error: `API: الولاية غير موجودة للكود ${code}`,
      };
    }

    const nameAr = match.wilayaNameAr || targetWilaya || "الولاية المحددة";
    if (match.available === true) {
      return {
        available: true,
        detail: `✅ ${nameAr} (${match.wilayaCode}) متاحة الآن للحجز!`,
      };
    }
    if (match.available === false) {
      return {
        available: false,
        detail: `${nameAr} (${match.wilayaCode}) غير متوفرة الآن`,
      };
    }

    return {
      available: null,
      detail: "",
      error: "API: availability غير واضحة",
    };
  } catch (e) {
    return { available: null, detail: "", error: `API error: ${e.message}` };
  }
}

async function fetchJsonWithTimeout(url, timeoutMs, retries) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: "GET",
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch (_e) {
        // keep json null
      }
      clearTimeout(t);
      return { ok: res.ok, status: res.status, json };
    } catch (e) {
      clearTimeout(t);
      lastErr = e;
      await sleep(400 + attempt * 400);
    }
  }
  throw lastErr || new Error("fetch failed");
}

// ─── DOM reader (runs INSIDE the page tab) ───────────
async function readAvailabilityFromPage(targetWilaya, targetCode) {
  try {
    const body = document.body ? document.body.innerText : "";
    const targetText = targetWilaya ? targetWilaya.toString().trim() : "";
    const targetCodeText = targetCode ? targetCode.toString().trim() : "";

    function normalizeArabic(text) {
      if (!text) return "";
      return text
        .toString()
        .trim()
        .toLowerCase()
        .normalize("NFKC")
        .replace(/[\u064B-\u065F\u0670]/g, "")
        .replace(/[إأآٱ]/g, "ا")
        .replace(/ى/g, "ي")
        .replace(/ة/g, "ه")
        .replace(/[^\u0600-\u06FFa-z0-9 ]/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
    }

    const targetNorm = normalizeArabic(targetText);

    // ── 1. Hard "closed" signals ──
    const closedPhrases = [
      "التسجيل مغلق",
      "الخدمة غير متاحة",
      "انتهت مدة التسجيل",
      "منتهية",
      "Service indisponible",
      "Inscriptions fermées",
    ];
    for (const p of closedPhrases) {
      if (body.includes(p))
        return { available: false, detail: "إشارة إغلاق: " + p };
    }

    function isTargetOptionText(text) {
      if (!text) return false;
      const normalized = normalizeArabic(text);
      if (targetNorm && normalized.includes(targetNorm)) return true;
      if (
        targetCodeText &&
        (text.includes("(" + targetCodeText + ")") ||
          text.includes("- " + targetCodeText) ||
          text.includes("/" + targetCodeText))
      ) {
        return true;
      }
      if (
        normalized.includes(normalizeArabic("سيدي بلعباس")) &&
        targetNorm.includes(normalizeArabic("سيدي بلعباس"))
      )
        return true;
      if (
        normalized.includes("sidi bel") &&
        targetNorm.includes(normalizeArabic("سيدي بلعباس"))
      )
        return true;
      return false;
    }

    function getDetailUnavailable() {
      return `${targetText} غير متوفرة الآن`;
    }

    function getDetailDisabled() {
      return `${targetText} معطّلة في القائمة`;
    }

    function getDetailAvailable() {
      return `✅ ${targetText} متاحة الآن للحجز!`;
    }

    function getFormPendingDetail() {
      return `نموذج التسجيل متاح — جاري البحث عن ${targetText}...`;
    }

    async function openCombobox(combobox) {
      if (!combobox) return;
      combobox.focus();
      combobox.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      combobox.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      combobox.click();
      combobox.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    function looksLikeWilayaElement(el) {
      if (!el) return false;
      const text = normalizeArabic((el.innerText || el.textContent || ""));
      if (text.includes(normalizeArabic("الولاية")) || text.includes("wilaya")) return true;
      const aria = normalizeArabic((el.getAttribute("aria-label") || "") + " " + (el.getAttribute("placeholder") || ""));
      return aria.includes(normalizeArabic("الولاية")) || aria.includes("wilaya");
    }

    function getAnyOpenOptions() {
      const selectors = [
        '[role="option"]',
        '[role="listbox"] *',
        '.select__option',
        '.mat-option',
        'li[aria-selected]',
        'ul[role="listbox"] li',
      ];
      const all = [];
      for (const s of selectors) {
        const nodes = document.querySelectorAll(s);
        for (const node of nodes) all.push(node);
      }
      return all.filter((n) => {
        const t = (n.innerText || n.textContent || "").trim();
        if (!t || t.length < 2) return false;
        const style = window.getComputedStyle(n);
        return style.display !== "none" && style.visibility !== "hidden";
      });
    }

    // ── 2. Search for the wilaya dropdown and actively open it ──
    var comboboxes = document.querySelectorAll('[role="combobox"], [aria-haspopup="listbox"], .select__control, .mat-select-trigger');
    for (var cb = 0; cb < comboboxes.length; cb++) {
      var combobox = comboboxes[cb];
      var cbText = (
        combobox.innerText ||
        combobox.textContent ||
        ""
      ).toLowerCase();

      // Check if this combobox or nearby label mentions wilaya
      var isWilayaCombo = looksLikeWilayaElement(combobox);
      if (!isWilayaCombo) {
        var prev = combobox.previousElementSibling;
        while (prev && prev.tagName !== "LABEL")
          prev = prev.previousElementSibling;
        if (
          prev &&
          looksLikeWilayaElement(prev)
        ) {
          isWilayaCombo = true;
        }
      }

      if (!isWilayaCombo) continue;

      await openCombobox(combobox);
      await new Promise((resolve) => setTimeout(resolve, 400));

      // Some UIs mount options in a portal outside combobox parent.
      for (var attempt = 0; attempt < 5; attempt++) {
        var options = getAnyOpenOptions();
        for (var opt = 0; opt < options.length; opt++) {
          var option = options[opt];
          var optText = (option.innerText || option.textContent || "").trim();

          if (isTargetOptionText(optText)) {
            const optionNorm = normalizeArabic(optText);
            if (
              optionNorm.includes(normalizeArabic("حجز غير متوفر")) ||
              optionNorm.includes(normalizeArabic("غير متوفر"))
            ) {
              return { available: false, detail: getDetailUnavailable() };
            }
            if (optionNorm.includes(normalizeArabic("حجز متوفر"))) {
              return { available: true, detail: getDetailAvailable() };
            }
            if (
              option.hasAttribute("aria-disabled") &&
              option.getAttribute("aria-disabled") === "true"
            ) {
              return { available: false, detail: getDetailDisabled() };
            }
            if (option.disabled) {
              return { available: false, detail: getDetailDisabled() };
            }
            var bgColor = window.getComputedStyle(option).backgroundColor;
            if (
              bgColor &&
              (bgColor.includes("rgb(252") ||
                bgColor.includes("rgb(248") ||
                bgColor.includes("rgb(254") ||
                bgColor.includes("rgb(229"))
            ) {
              return { available: false, detail: getDetailUnavailable() };
            }
            return { available: true, detail: getDetailAvailable() };
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }

    // ── 3. Fallback: Search for classic select elements ──
    var selects = document.querySelectorAll("select");
    for (var i = 0; i < selects.length; i++) {
      var sel = selects[i];
      var label = (sel.name + " " + sel.id + " " + sel.className).toLowerCase();
      if (
        !label.includes("wilaya") &&
        !label.includes("province") &&
        !label.includes("ولاية")
      )
        continue;
      var opts = sel.options;
      for (var j = 0; j < opts.length; j++) {
        var opt = opts[j];
        var val = (opt.value || "").toString();
        var text = (opt.text || "").trim();
        var isTarget =
          val === targetCode ||
          text.includes(targetText) ||
          (targetNorm.includes(normalizeArabic("سيدي بلعباس")) &&
            text.toLowerCase().includes("sidi bel"));
        if (isTarget) {
          var textNorm = normalizeArabic(text);
          if (opt.disabled)
            return { available: false, detail: getDetailDisabled() };
          if (
            textNorm.includes(normalizeArabic("حجز غير متوفر")) ||
            textNorm.includes(normalizeArabic("غير متوفر"))
          )
            return { available: false, detail: getDetailUnavailable() };
          if (textNorm.includes(normalizeArabic("حجز متوفر")))
            return { available: true, detail: getDetailAvailable() };
          return { available: true, detail: getDetailAvailable() };
        }
      }
    }

    // ── 4. Backup: Search text for explicit availability info ──
    if (
      targetText &&
      body.includes(targetText) &&
      body.includes("حجز غير متوفر")
    ) {
      return {
        available: false,
        detail: `${targetText} غير متوفرة (موجودة في الصفحة لكن غير متاحة)`,
      };
    }

    if (targetText && body.includes(targetText)) {
      return {
        available: null,
        detail: `تم اكتشاف ${targetText} — جاري التحقق من الحالة...`,
      };
    }

    // ── 5. Form present = registration open (needs better interaction) ──
    var hasForm = document.querySelector("form") !== null;
    var inputCount = document.querySelectorAll("input").length;
    if (hasForm && inputCount > 1) {
      return { available: null, detail: getFormPendingDetail() };
    }

    return {
      available: null,
      detail: "لم يتم العثور على قائمة الولاية/الخيار المستهدف في الصفحة",
    };
  } catch (e) {
    return { error: e.message, available: null };
  }
}

// ─── Wait for tab to finish loading ──────────────────
function waitForTabLoad(tabId) {
  return new Promise(function (resolve) {
    var timeout = setTimeout(function () {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }, 15000);

    function listener(id, info) {
      if (id === tabId && info.status === "complete") {
        clearTimeout(timeout);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });
}

function sleep(ms) {
  return new Promise(function (r) {
    setTimeout(r, ms);
  });
}

// ─── Save status ─────────────────────────────────────
async function saveStatus(result) {
  var prev = await chrome.storage.local.get("history");
  var history = prev.history || [];
  history.unshift(Object.assign({}, result));
  if (history.length > 50) history.length = 50;
  await chrome.storage.local.set({ lastCheck: result, history: history });

  if (result.available === true) {
    chrome.action.setBadgeText({ text: "✓" });
    chrome.action.setBadgeBackgroundColor({ color: "#16a34a" });
  } else if (result.error && result.error.includes("تفاعل")) {
    chrome.action.setBadgeText({ text: "~" });
    chrome.action.setBadgeBackgroundColor({ color: "#6366f1" });
  } else if (result.error) {
    chrome.action.setBadgeText({ text: "!" });
    chrome.action.setBadgeBackgroundColor({ color: "#f59e0b" });
  } else {
    chrome.action.setBadgeText({ text: "" });
  }
}

// ─── Notification ─────────────────────────────────────
async function sendNotification(isTest, wilayaName) {
  if (!isTest) {
    var stored = await chrome.storage.local.get("lastNotified");
    var lastNotified = stored.lastNotified;
    if (lastNotified && Date.now() - lastNotified < 10 * 60 * 1000) return;
    await chrome.storage.local.set({ lastNotified: Date.now() });
  }

  chrome.notifications.create("adhahi-" + Date.now(), {
    type: "basic",
    iconUrl: "icons/icon128.png",
    title: isTest ? "🧪 اختبار الإشعار" : "🐑 الأغنام متاحة الآن! — adhahi.dz",
    message: isTest
      ? "هذا إشعار تجريبي — التطبيق يعمل بشكل صحيح ✅"
      : `⚡ وُجدت أغنام لولاية ${wilayaName || "المحددة"}! اضغط للتسجيل فوراً.`,
    priority: 2,
    requireInteraction: true,
    buttons: [{ title: "🔗 فتح adhahi.dz" }],
  });
}

chrome.notifications.onClicked.addListener(function () {
  chrome.tabs.create({ url: SITE_URL });
});
chrome.notifications.onButtonClicked.addListener(function () {
  chrome.tabs.create({ url: SITE_URL });
});
