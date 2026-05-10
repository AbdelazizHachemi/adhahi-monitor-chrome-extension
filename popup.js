// =====================================================
// Adhahi.dz Monitor — Popup Script
// =====================================================

const $ = (id) => document.getElementById(id);

let checkCount = 0;
const WILAYAS = [
  { code: "01", name: "أدرار" },
  { code: "02", name: "الشلف" },
  { code: "03", name: "الأغواط" },
  { code: "04", name: "أم البواقي" },
  { code: "05", name: "باتنة" },
  { code: "06", name: "بجاية" },
  { code: "07", name: "بسكرة" },
  { code: "08", name: "بشار" },
  { code: "09", name: "البليدة" },
  { code: "10", name: "البويرة" },
  { code: "11", name: "تمنراست" },
  { code: "12", name: "تبسة" },
  { code: "13", name: "تلمسان" },
  { code: "14", name: "تيارت" },
  { code: "15", name: "تيزي وزو" },
  { code: "16", name: "الجزائر" },
  { code: "17", name: "الجلفة" },
  { code: "18", name: "جيجل" },
  { code: "19", name: "سطيف" },
  { code: "20", name: "سعيدة" },
  { code: "21", name: "سكيكدة" },
  { code: "22", name: "سيدي بلعباس" },
  { code: "23", name: "عنابة" },
  { code: "24", name: "قالمة" },
  { code: "25", name: "قسنطينة" },
  { code: "26", name: "المدية" },
  { code: "27", name: "مستغانم" },
  { code: "28", name: "المسيلة" },
  { code: "29", name: "معسكر" },
  { code: "30", name: "ورقلة" },
  { code: "31", name: "وهران" },
  { code: "32", name: "البيض" },
  { code: "33", name: "إليزي" },
  { code: "34", name: "برج بوعريريج" },
  { code: "35", name: "بومرداس" },
  { code: "36", name: "الطارف" },
  { code: "37", name: "تندوف" },
  { code: "38", name: "تيسمسيلت" },
  { code: "39", name: "الوادي" },
  { code: "40", name: "خنشلة" },
  { code: "41", name: "سوق أهراس" },
  { code: "42", name: "تيبازة" },
  { code: "43", name: "ميلة" },
  { code: "44", name: "عين الدفلى" },
  { code: "45", name: "النعامة" },
  { code: "46", name: "عين تموشنت" },
  { code: "47", name: "غرداية" },
  { code: "48", name: "غليزان" },
  { code: "49", name: "تيميمون" },
  { code: "50", name: "برج باجي مختار" },
  { code: "51", name: "أولاد جلال" },
  { code: "52", name: "بني عباس" },
  { code: "53", name: "عين صالح" },
  { code: "54", name: "إن قزام" },
  { code: "55", name: "تقرت" },
  { code: "56", name: "جانت" },
  { code: "57", name: "المغير" },
  { code: "58", name: "المنيعة" },
];

function fillWilayas() {
  const select = $("wilayaSelect");
  if (!select) return;
  const options = WILAYAS.map(
    (w) => `<option value="${w.code}">${w.name} (${w.code})</option>`,
  ).join("");
  select.innerHTML = `<option value="">اختر الولاية...</option>${options}`;
}

// ─── Init ────────────────────────────────────────────
async function init() {
  fillWilayas();
  const data = await chrome.storage.local.get([
    "enabled",
    "intervalMinutes",
    "lastCheck",
    "history",
    "wilayaName",
    "wilayaCode",
  ]);

  // Wilaya config
  $("wilayaSelect").value = data.wilayaCode || "22";
  updateWilayaSub();

  // Restore toggle
  $("enableToggle").checked = data.enabled !== false;

  // Restore interval (supports half-minute = 30s on Chrome 120+)
  const iv =
    data.intervalMinutes != null && Number.isFinite(Number(data.intervalMinutes))
      ? Number(data.intervalMinutes)
      : 0.5;
  const opt = [...$("intervalSelect").options].find((o) => Number(o.value) === iv);
  $("intervalSelect").value = opt ? opt.value : "0.5";

  // Display last check
  if (data.lastCheck) {
    renderStatus(data.lastCheck);
  }

  // History
  if (data.history?.length) {
    checkCount = data.history.length;
    renderHistory(data.history);
  }

  $("checkCount").textContent = checkCount;

  // Next alarm countdown
  updateNextAlarmCountdown();
  setInterval(updateNextAlarmCountdown, 10000);
}

function updateWilayaSub() {
  const code = $("wilayaSelect").value.trim();
  const selected = WILAYAS.find((w) => w.code === code);
  const name = selected ? selected.name : "";
  $("wilayaSub").textContent =
    name && code
      ? `المنطقة المراقبة: ${name} (Wilaya ${code})`
      : "المنطقة المراقبة · Zone surveillée";
}

// ─── Render status ────────────────────────────────────
function renderStatus(result) {
  const pill = $("statusPill");
  const text = $("statusText");
  const timeEl = $("lastCheckTime");
  const methodEl = $("methodInfo");
  const alertBanner = $("alertBanner");

  const ago = result.timestamp ? timeAgo(result.timestamp) : "—";
  timeEl.textContent = `آخر فحص: ${ago}`;

  // Clear all classes
  pill.className = "status-pill";

  if (result.available === true) {
    pill.classList.add("pill-available");
    text.textContent = "✅ متاح الآن!";
    alertBanner.classList.add("show");
    methodEl.textContent = result.detail || "";
  } else if (result.error && result.error.includes("تفاعل")) {
    // Inconclusive - form found but needs interaction
    pill.classList.add("pill-checking");
    text.textContent = "🔄 يتم الفحص...";
    methodEl.textContent = result.detail || result.error;
    alertBanner.classList.remove("show");
  } else if (result.error) {
    pill.classList.add("pill-error");
    text.textContent = "⚠️ لا توجد بيانات واضحة";
    methodEl.textContent = result.detail || result.error;
    alertBanner.classList.remove("show");
  } else {
    pill.classList.add("pill-waiting");
    text.textContent = "⏳ غير متاح بعد";
    methodEl.textContent = result.detail || "";
    alertBanner.classList.remove("show");
  }
}

// ─── Render history ───────────────────────────────────
function renderHistory(history) {
  const list = $("historyList");
  if (!history?.length) {
    list.innerHTML = `<div class="history-item"><span class="history-time">—</span><span class="history-status his-no">لا يوجد سجل بعد</span></div>`;
    return;
  }
  list.innerHTML = history
    .slice(0, 15)
    .map((h) => {
      const cls = h.available ? "his-ok" : h.error ? "his-err" : "his-no";
      const label = h.available
        ? "✅ متاح"
        : h.error
          ? "⚠️ خطأ"
          : "❌ غير متاح";
      return `
      <div class="history-item">
        <span class="history-time">${timeAgo(h.timestamp)}</span>
        <span class="history-status ${cls}">${label}</span>
      </div>`;
    })
    .join("");
}

// ─── Next alarm countdown ─────────────────────────────
async function updateNextAlarmCountdown() {
  const alarm = await chrome.alarms.get("adhahi-check");
  if (alarm) {
    const sec = Math.max(0, Math.round((alarm.scheduledTime - Date.now()) / 1000));
    if (sec < 120) $("nextCheck").textContent = `${sec}s`;
    else $("nextCheck").textContent = `${Math.round(sec / 60)} min`;
  } else {
    $("nextCheck").textContent = "—";
  }
}

// ─── Time formatting ──────────────────────────────────
function timeAgo(ts) {
  const diff = Date.now() - ts;
  if (diff < 60000) return "الآن";
  if (diff < 3600000) return `منذ ${Math.round(diff / 60000)} دقيقة`;
  return new Date(ts).toLocaleTimeString("ar-DZ", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

// ─── Event listeners ──────────────────────────────────
async function saveWilayaAndCheck() {
  const code = $("wilayaSelect").value.trim();
  const selected = WILAYAS.find((w) => w.code === code);
  const name = selected ? selected.name : "";
  if (!name || !code) return;

  await chrome.storage.local.set({ wilayaName: name, wilayaCode: code });
  updateWilayaSub();

  $("statusPill").className = "status-pill pill-checking";
  $("statusText").textContent = "🔍 جارٍ الفحص...";
  $("lastCheckTime").textContent = "الآن...";

  await chrome.runtime.sendMessage({ action: "reschedule" });
  const result = await chrome.runtime.sendMessage({ action: "checkNow" });
  renderStatus(result);

  const data = await chrome.storage.local.get("history");
  checkCount = (data.history || []).length;
  $("checkCount").textContent = checkCount;
  renderHistory(data.history || []);
  updateNextAlarmCountdown();
}

$("wilayaSelect").addEventListener("change", () => {
  saveWilayaAndCheck().catch(() => {
    $("statusPill").className = "status-pill pill-error";
    $("statusText").textContent = "⚠️ خطأ";
  });
});

// Toggle monitoring on/off
$("enableToggle").addEventListener("change", async (e) => {
  await chrome.storage.local.set({ enabled: e.target.checked });
  await chrome.runtime.sendMessage({ action: "reschedule" });
});

// Change interval
$("intervalSelect").addEventListener("change", async (e) => {
  const v = Number(e.target.value);
  await chrome.storage.local.set({
    intervalMinutes: Number.isFinite(v) && v > 0 ? v : 0.5,
  });
  await chrome.runtime.sendMessage({ action: "reschedule" });
  updateNextAlarmCountdown();
});

// Check Now button
$("checkNowBtn").addEventListener("click", async () => {
  const btn = $("checkNowBtn");
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span> جارٍ الفحص...`;

  // Update status to "checking"
  $("statusPill").className = "status-pill pill-checking";
  $("statusText").textContent = "🔍 جارٍ الفحص...";
  $("lastCheckTime").textContent = "الآن...";

  try {
    const result = await chrome.runtime.sendMessage({ action: "checkNow" });
    renderStatus(result);

    // Refresh history
    const data = await chrome.storage.local.get("history");
    checkCount = (data.history || []).length;
    $("checkCount").textContent = checkCount;
    renderHistory(data.history || []);
  } catch (e) {
    $("statusText").textContent = "⚠️ خطأ";
  }

  btn.disabled = false;
  btn.innerHTML = `<span>🔍</span> فحص الآن`;
  updateNextAlarmCountdown();
});

// Open site
$("openSiteBtn").addEventListener("click", () => {
  chrome.tabs.create({ url: "https://adhahi.dz/register" });
});

// ─── Start ────────────────────────────────────────────
init();
