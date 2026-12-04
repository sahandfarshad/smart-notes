# 📒 دفترچه هوشمند (Smart Notes)

هر چیزی رو کوتاه بنویس: تاریخ تعویض روغن، آدرس یک سایت، شماره تلفن، یک اتفاق…
هوش مصنوعی (Gemini یا هر سرویس سازگار با OpenAI / Anthropic) متن رو می‌خونه و **دسته، زیر دسته، عنوان، جزئیات و تگ‌های فارسی و انگلیسی** براش می‌سازه.

- 🖥️ **پنل وب** روی سرور خودت (Docker، بدون کامپایل)
- 📱 **اپ اندروید** با همون ظاهر، کاملاً **آفلاین**، با امکان اتصال به سرور
- 🔍 **جستجوی لحظه‌ای مثل گوگل**: با هر حرف نتیجه میاد، فارسی/انگلیسی، اعداد فارسی و لاتین، ی/ي و ک/ك یکی حساب میشن

---

## 🚀 نصب روی سرور (یک خط)

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/sahandfarshad/smart-notes/main/install.sh)
```

پورت، نام کاربری و رمز رو می‌پرسه، Docker رو (اگه نباشه) نصب می‌کنه، ایمیج آماده رو دانلود می‌کنه و منوی مدیریت باز میشه.
بعداً هر وقت خواستی:

```bash
smartnotes
```

منوی مدیریت (انگلیسی):

```
  Panel  : http://1.2.3.4:8080
  Status : running     SSL: off     User: admin
   1) Start                 8) Remove SSL
   2) Stop                  9) Show Android sync token
   3) Restart              10) Backup data
   4) Status & logs        11) Restore backup
   5) Change username / password
   6) Change port          12) Update
   7) Setup SSL            13) Uninstall
   0) Exit
```

- **SSL**: دامنه رو بده، گواهی رایگان Let's Encrypt با Caddy گرفته میشه و آدرس پنل `https://دامنه` میشه. با Remove SSL دوباره `http://IP:PORT` میشه.
- داده‌ها در `/opt/smart-notes/data` هستن.

## 📱 اپ اندروید

دانلود مستقیم آخرین نسخه:
**https://github.com/sahandfarshad/smart-notes/releases/latest/download/smart-notes.apk**

- بدون سرور کار می‌کنه؛ داده روی گوشی ذخیره میشه و کلید Gemini رو در تنظیمات اپ وارد می‌کنی.
- اگه آفلاین ثبت کنی، ذخیره میشه و وقتی اینترنت اومد خودکار دسته‌بندی میشه.

### اتصال به سرور
1. پنل وب › تنظیمات › «اتصال اپ اندروید» › کپی توکن (یا در SSH: `smartnotes` › گزینه 9)
2. اپ › تنظیمات › «اتصال به سرور» (اول صفحه) › چسباندن توکن › اتصال
3. تنظیمات هوش مصنوعی (کلید و مدل) از سرور روی گوشی میاد و همه یادداشت‌ها دوطرفه یکی میشن.
4. از اون به بعد همه‌چیز خودکار همگام میشه (باز کردن اپ، بعد از هر تغییر، هر یک دقیقه):
   هر یادداشت شناسه یکتای خودش رو داره؛ از هر طرف اضافه، ویرایش یا حذف بشه، طرف دیگه هم همون میشه. تغییر تنظیمات AI روی گوشی هم به سرور میره.

## 💾 پشتیبان و بازیابی
تنظیمات › پشتیبان و بازیابی: دانلود فایل JSON (اختیاری با کلیدهای API) و بازیابی به صورت «ادغام» یا «جایگزینی کامل».

## ⚙️ هوش مصنوعی
کلید API رو وارد کن و «دریافت مدل‌ها» رو بزن؛ همه مدل‌های موجود به صورت کارت میان. روی هر کارت بزنی تست میشه (یا «تست همه») و از بین سالم‌ها یکی رو انتخاب می‌کنی. اسم مدل دستی لازم نیست.

| سرویس | نوع | Base URL |
|---|---|---|
| Gemini | Gemini | `https://generativelanguage.googleapis.com/v1beta` |
| OpenAI | OpenAI-compatible | `https://api.openai.com/v1` |
| OpenRouter | OpenAI-compatible | `https://openrouter.ai/api/v1` |
| DeepSeek | OpenAI-compatible | `https://api.deepseek.com/v1` |
| Ollama | OpenAI-compatible | `http://SERVER:11434/v1` |
| Anthropic | Anthropic-compatible | `https://api.anthropic.com/v1` |

## 🛠️ برای توسعه
```bash
npm install && npm start      # http://localhost:8080
```
- `public/` رابط کاربری مشترک وب و اندروید (`core.js` هوش مصنوعی و جستجو، `store.js` لایه داده)
- `server.js` API و پنل وب، `cli.js` ابزار منوی SSH
- Actions: ایمیج Docker روی GHCR و APK در Releases

> کلید امضای APK (`android-signing/`) برای اینکه نسخه‌های جدید روی نسخه قبلی نصب بشن داخل ریپو است. چون ریپو عمومی است، اگر خواستی بعداً به GitHub Secrets منتقلش می‌کنیم.

## v4 – finding things (offline)
- **Browse tab**: tree (category › subcategory › notes, with counts and last date) and a Jalali timeline (year › month).
- **Topic card** (ℹ️ in the tree): count, last/first time, days since, usual interval and estimated next date, latest value of every field.
- **Persian-aware search**: ignores spaces/half-spaces, Persian suffixes (ها/های/…), and small typos.
- **Filters**: date range (7/30 days, this/last Jalali year) and kind (link, contact, amount, dated, idea).
- **Pinned notes** (synced), **recent searches**, **on this day in earlier years**, **related notes** in the editor.

## v4.2 – useful info (📎 کاربردی)
- New **کاربردی** tab for things you use every day: links, card numbers, addresses, and **images** (ID card, QR code, screenshots…).
- One tap copies the text; links have an open button; images can be copied (HTTPS) or shared/saved (Android share sheet, or download on HTTP).
- Images: pick a file, or paste with Ctrl+V on desktop. They are shrunk on the device (max 1800px JPEG) before saving.
- 🔒 **The AI never sees this section**: it lives in its own table (`infos`) on the server and its own store on the phone, and is never passed to the classifier.
- Synced with the Android app incrementally (only new or changed items travel, so images don't slow sync), and included in backup/restore.

## v4.9.0 – app PIN lock (Android, offline)
- Settings › 🔒 قفل اپ: set, change or remove a 4-digit code. Stored only on the phone as a PBKDF2 hash; never synced or sent anywhere.
- Asks for the code on start and after leaving the app (immediately, 1 min or 5 min). After 5 wrong tries: wait 30s, doubling up to 1h.
- Forgot the code: clear the app's data (sync to the server first).
- The APK also gets v4.8 public share links (needs a connected server).

## v4.8.0 – public share links (like Dropbox)
- In the card viewer, 🌐 creates a public link for ONE item: the card text, one image or one file. Choose how long it works (1 hour, 1 day, 7 days, 30 days or no expiry).
- The link is a random 256-bit token (/s/…). It opens only that item; no login, no access to anything else. Wrong, expired or revoked links all show the same "not found".
- Every link of a card is listed in the viewer with its views; ✕ revokes it. Deleting the card, the image or the file also kills its link.
- Shared files are served sandboxed (an uploaded HTML/SVG can never run on your panel). Use SSL so links are not sent in plain text.

## v4.7.3 – Android app update
- The Android app gets everything from v4.5–v4.7.2: menu groups, plans, pinned cards, multi-image cards, categories, deleting single images.
- Files can now be added from the phone too (📎 افزودن فایل). They upload straight to your server, so the app must be connected (Settings). Text, images and files are never sent to the AI.

## v4.7.2 – SSL that works next to other programs
- SSL (menu option 7) no longer needs Caddy/Docker Hub or nginx: certbot gets the certificate on the host and the app serves HTTPS itself on the port you choose (443 if free, otherwise e.g. 8443).
- If port 80 is used by another program (xray, a panel, nginx…), the manager shows which one and asks to pause it for about a minute; it is started again automatically. Renewals (about every 60 days) do the same short pause. Renewed certificates are picked up without a restart.
- Removing SSL (option 8) also deletes the certificate, so the renewal pauses stop.

## v4.7.1 – pinned useful cards, delete one image
- Pin (📌) a useful card: it shows again at the top under "پرکاربردها" and also stays in its own place and category.
- Files on a card now show a paperclip 📎 instead of the pin.
- In the card viewer each image has a 🗑️ button to delete just that image.

## v4.7 – sections, plans, font
- Bottom bar has four sections, each with sub-tabs at the top: حافظه (خانه / درختی / جدول), کاربردی (همه / دسته‌ها), برنامه‌ها, تنظیمات.
- برنامه‌ها: today's plans plus goals for 1 week, 1 month, 3 months, 6 months and 1 year, each with date and time and a done check. Anything whose date has passed moves to History by itself. Never sent to the AI. Synced and included in backups.
- Font: system font by default (thinner, like ChatGPT); Vazirmatn can be chosen in Settings.

## v4.6.1 – category picker, polished look
- Card editor shows existing categories as chips to tap (no typing needed).
- More refined design: gradient accents, glass surfaces, hover glow on cards (sizes unchanged).

## v4.6 – login page, new look, files on cards
- Web panel shows only a login page until you sign in.
- New design with light / dark theme (button at the top; the last choice is remembered). Version shown at the top and in the SSH manager (`smartnotes`), which also says when a newer version is available.
- "کاربردی" tab is ordered strictly by the time each card was added; the AI changes nothing there. New tab "دسته‌ها" shows the same cards grouped by category (the AI only sees titles).
- Any file can be attached to a card (each up to 500 MB, stored in `data/files`, never sent to the AI); cards with files show 📌. SSH backup includes the files.
- Released to the web panel first (`[web-only]`).

## v4.5 – useful info: several images, categories, same-size cards
- A card can hold up to 20 images together with its text; tap the picture to see, copy or share each one.
- Categories for cards with chips on top. The AI suggests a category **from the title only** (endpoint `POST /api/infos/:uid/classify`); the text and images are never sent.
- Every card has the same size, so a long list stays easy to scan.
- Released to the web panel first (APK build skipped with `[web-only]` in the commit message).

## v4.4 – new icon
- New app icon (note page + AI sparkle). `icon.svg` and `icon.png` (512px) at the repo root; Android icons in `assets/`.

## v4.3 – retry AI
- Notes that failed to classify (e.g. Gemini's "User location is not supported" from Iran IPs) show a **🔄 تلاش دوباره** button, and the home page has **تلاش دوباره همه**: turn on a VPN and tap it.
- The location error is shown in plain Persian.
