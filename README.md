# 🐑 Adhahi Monitor — Chrome Extension

Chrome extension to monitor sheep booking availability on `adhahi.dz` by wilaya and send desktop notifications when booking becomes available.

---

The extension checks availability using:

- **Primary**: public API endpoint (fast)
- **Fallback**: reads the dropdown status from `adhahi.dz/register` (DOM scan)

## 📦 تثبيت الإضافة | Installation

### الخطوات بالعربية:

1. افتح **Google Chrome**
2. اذهب إلى: `chrome://extensions/`
3. فعّل **وضع المطور** (Developer Mode) من أعلى اليمين
4. اضغط **"Load unpacked"** (تحميل غير مضغوط)
5. اختر مجلد `adhahi-monitor` (الذي يحتوي على هذه الملفات)
6. ستظهر الإضافة في شريط Chrome 🎉

### Steps in French:

1. Ouvrez **Google Chrome**
2. Allez sur: `chrome://extensions/`
3. Activez le **Mode développeur** (en haut à droite)
4. Cliquez **"Load unpacked"**
5. Sélectionnez le dossier `adhahi-monitor`
6. L'extension apparaît dans votre barre Chrome 🎉

---

## 🚀 الاستخدام | Utilisation

- اضغط على أيقونة الخروف 🐑 في شريط Chrome
- الإضافة تراقب **adhahi.dz** تلقائياً كل دقيقتين
- عند توفر الأغنام لولاية **سيدي بلعباس**، ستتلقى:
  - 🔔 إشعار فوري على سطح المكتب
  - ✅ علامة خضراء على أيقونة الإضافة
  - 🎉 تنبيه داخل نافذة الإضافة

### الأزرار:

- **فحص الآن**: فحص فوري بدون انتظار
- **فتح الموقع**: يفتح adhahi.dz/register مباشرة

---

## ⚙️ الإعدادات | Paramètres

| الإعداد        | الخيارات             |
| -------------- | -------------------- |
| تفعيل المراقبة | تشغيل / إيقاف        |
| فترة الفحص     | 1 / 2 / 5 / 10 دقائق |

---

## 🔧 ملاحظات تقنية

- الإضافة تستخدم **Chrome Alarms API** للفحص الدوري
- تتحقق من API العام في `adhahi.dz`
- إذا فشل الـ API، تستخدم فحص DOM من صفحة التسجيل كخطة بديلة
- سجل آخر 50 فحص محفوظ محلياً
- لا ترسل بياناتك لأي خادم خارجي

---

## ❓ المشاكل الشائعة | Dépannage

**لا تظهر الإشعارات؟**
→ تأكد من تفعيل الإشعارات في إعدادات Chrome وإعدادات النظام

**الإضافة لا تفحص تلقائياً؟**
→ تأكد أن خيار "تفعيل المراقبة" مُفعَّل في الإضافة

**خطأ في الفحص؟**
→ قد يكون الموقع مؤقتاً غير متاح، ستعاود المحاولة تلقائياً

---

## 📦 Chrome Web Store packaging (important)

When uploading to Chrome Web Store, zip **only** these files/folders:

- `manifest.json`
- `background.js`
- `popup.html`
- `popup.js`
- `icons/`

Do **not** include: `.env`, `node_modules/`, bot/relay files, or any secrets.

## 🔐 Privacy policy

See `PRIVACY_POLICY.md`.

🇩🇿 بالتوفيق في حجز أغنامك! Good luck getting your sheep! Bonne chance! 🐑✨
