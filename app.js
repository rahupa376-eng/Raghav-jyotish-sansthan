/**
 * Raghav Jyotish Sansthan — Devotional Astrology Website + ₹1100 Advance UPI Booking + Instant Accept + Owner Admin Panel
 * Run: node app.js (Node.js v18+)
 */
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

(function loadEnv() {
  const p = path.join(__dirname, ".env");
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq === -1) continue;
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (!process.env[k]) process.env[k] = v;
  }
})();

// ==================== CONFIGURATION (यहाँ अपनी UPI ID, नंबर और पासवर्ड बदल सकते हैं) ====================
const PORT = Number(process.env.PORT || 3000);
const UPI_ID = process.env.UPI_ID || "8707232607@kotakbank";
const UPI_NUMBER = process.env.UPI_NUMBER || "8707232607";
const PAYEE_NAME = process.env.PAYEE_NAME || "RAGHAV JYOTISH SANSTHAN";
const ADVANCE_BOOKING_INR = Number(process.env.ADVANCE_BOOKING_INR || 1100); // हर सेवा के लिए ₹1100 एडवांस बुकिंग शुल्क
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "Up56@0948"; // <-- यहाँ से आप एडमिन पासवर्ड बदल सकते हैं
const SESSION_SECRET = process.env.ADMIN_SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const DB_FILE = process.env.VERCEL
  ? path.join(require("os").tmpdir(), "bookings.json")
  : path.join(__dirname, "bookings.json");
const UPSTASH_URL = (process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || "";
const USE_CLOUD_DB = Boolean(UPSTASH_URL && UPSTASH_TOKEN);
const REDIS_HASH_KEY = "rjs_bookings_v1";

async function upstashCmd(cmdArgs) {
  const res = await fetch(UPSTASH_URL, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + UPSTASH_TOKEN,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(cmdArgs)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(data.error || ("Cloud DB error: " + res.status));
  return data.result;
}

function readLocalBookings() {
  try { return fs.existsSync(DB_FILE) ? (JSON.parse(fs.readFileSync(DB_FILE, "utf8")) || []) : []; }
  catch { return []; }
}
function writeLocalBookings(list) {
  const tmp = DB_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), "utf8");
  fs.renameSync(tmp, DB_FILE);
}

async function dbListBookings() {
  if (USE_CLOUD_DB) {
    const raw = await upstashCmd(["HGETALL", REDIS_HASH_KEY]);
    const list = [];
    if (Array.isArray(raw)) {
      for (let i = 0; i < raw.length; i += 2) {
        try { list.push(JSON.parse(raw[i + 1])); } catch {}
      }
    } else if (raw && typeof raw === "object") {
      for (const v of Object.values(raw)) {
        try { list.push(JSON.parse(v)); } catch {}
      }
    }
    list.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    return list;
  }
  return readLocalBookings();
}

async function dbGetBooking(bookingId) {
  if (USE_CLOUD_DB) {
    const raw = await upstashCmd(["HGET", REDIS_HASH_KEY, bookingId]);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }
  return readLocalBookings().find(x => x.bookingId === bookingId) || null;
}

async function dbSaveBooking(booking) {
  if (USE_CLOUD_DB) {
    await upstashCmd(["HSET", REDIS_HASH_KEY, booking.bookingId, JSON.stringify(booking)]);
    return;
  }
  const list = readLocalBookings();
  const idx = list.findIndex(x => x.bookingId === booking.bookingId);
  if (idx === -1) list.unshift(booking);
  else list[idx] = booking;
  writeLocalBookings(list);
}

async function dbDeleteBooking(bookingId) {
  if (USE_CLOUD_DB) {
    const deleted = await upstashCmd(["HDEL", REDIS_HASH_KEY, bookingId]);
    return Number(deleted) > 0;
  }
  const list = readLocalBookings();
  const next = list.filter(b => b.bookingId !== bookingId);
  if (next.length === list.length) return false;
  writeLocalBookings(next);
  return true;
}
function safeEqual(a, b) {
  const h1 = crypto.createHash("sha256").update(String(a || "")).digest();
  const h2 = crypto.createHash("sha256").update(String(b || "")).digest();
  return crypto.timingSafeEqual(h1, h2);
}
function signToken(obj) {
  const data = Buffer.from(JSON.stringify(obj)).toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(data).digest("base64url");
  return `${data}.${sig}`;
}
function verifyToken(tok) {
  if (!tok || !tok.includes(".")) return null;
  const [data, sig] = tok.split(".");
  if (!safeEqual(sig, crypto.createHmac("sha256", SESSION_SECRET).update(data).digest("base64url"))) return null;
  try {
    const p = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
    return p.exp && p.exp > Date.now() ? p : null;
  } catch { return null; }
}
function readBody(req, max = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let total = 0;
    req.on("data", c => { total += c.length; if (total > max) { req.destroy(); reject(new Error("Too large")); return; } chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
function sendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}
function sendHtml(res, status, html) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon"
};

// तीनों फोटो के लिए स्मार्ट केस-इनसेंसिटिव और मल्टी-एक्सटेंशन मैपिंग
const IMAGE_CANDIDATES = {
  "/images/hero-acharya.jpeg": ["hero-acharya", "astro-raghav", "input_file_0", "photo1", "pic1", "img1", "image1", "hero", "rahul", "dp", "1"],
  "/images/logo-emblem.png": ["logo-emblem", "logo", "emblem", "sansthan-logo", "input_file_1", "photo2", "pic2", "img2", "image2", "2"],
  "/images/about-temple.png": ["about-temple", "acharya-rahul", "temple", "mandir", "about", "input_file_2", "photo3", "pic3", "img3", "image3", "3"]
};
const IMAGE_EXTS = [".jpeg", ".jpg", ".png", ".webp"];
const IMAGE_DIRS = ["public/images", "images", "public", "."];

function resolveAliasedImage(reqPath) {
  const names = IMAGE_CANDIDATES[reqPath];
  if (!names) return null;
  for (const dirRel of IMAGE_DIRS) {
    const dirAbs = path.resolve(__dirname, dirRel);
    if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) continue;
    let files = [];
    try { files = fs.readdirSync(dirAbs); } catch { continue; }
    const lowerMap = new Map(files.map(f => [f.toLowerCase(), f]));
    for (const base of names) {
      for (const ext of IMAGE_EXTS) {
        const hit = lowerMap.get((base + ext).toLowerCase());
        if (hit) {
          const full = path.join(dirAbs, hit);
          if (fs.statSync(full).isFile()) return full;
        }
      }
      // Windows में छिपे एक्सटेंशन की वजह से बनी डबल-एक्सटेंशन फाइलें भी पहचानें (जैसे hero-acharya.jpeg.jpg)
      const prefix = base.toLowerCase() + ".";
      const doubleExtHit = files.find(f => {
        const lf = f.toLowerCase();
        return lf.startsWith(prefix) && IMAGE_EXTS.some(ext => lf.endsWith(ext));
      });
      if (doubleExtHit) {
        const full = path.join(dirAbs, doubleExtHit);
        if (fs.statSync(full).isFile()) return full;
      }
    }
  }
  return null;
}

function sendFile(abs, res) {
  res.writeHead(200, {
    "Content-Type": MIME[path.extname(abs).toLowerCase()] || "application/octet-stream",
    "Cache-Control": "public, max-age=86400"
  });
  fs.createReadStream(abs).pipe(res);
}

function tryServeStatic(reqPath, res) {
  const aliased = resolveAliasedImage(reqPath);
  if (aliased) {
    sendFile(aliased, res);
    return true;
  }
  const rel = reqPath.replace(/^\/+/, "");
  if (!rel || rel.includes("..")) return false;
  for (const fp of [path.join(__dirname, "public", rel), path.join(__dirname, rel)]) {
    const abs = path.resolve(fp);
    if (!abs.startsWith(path.resolve(__dirname) + path.sep)) continue;
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      sendFile(abs, res);
      return true;
    }
  }
  return false;
}

const REFUND_HTML = `<!doctype html><html lang="hi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Refund & Cancellation | Raghav Jyotish Sansthan</title><style>body{font-family:system-ui;max-width:900px;margin:auto;padding:30px;line-height:1.7;color:#2b211c;background:#fff9ef}a{color:#7b1e0c}h1,h2{color:#65170c}</style><h1>Refund / Cancellation Policy</h1><p>किसी पूजा/सेवा की दक्षिणा या advance payment से पहले जजमान को सेवा, तारीख और राशि की पुष्टि WhatsApp/फोन पर करनी चाहिए।</p><h2>Cancellation / Rescheduling</h2><p>Cancellation या rescheduling के लिए 7607577210 पर संपर्क करें। Refund की पात्रता सेवा की स्थिति और आपसी सहमति के अनुसार तय होगी।</p><h2>Payment issue</h2><p>यदि UPI payment हो गया लेकिन booking confirmation नहीं मिली, तो transaction/UTR details साझा करके सत्यापन कराया जा सकता है।</p><p><a href="index.html">← मुख्य वेबसाइट</a></p></html>`;

const PRIVACY_HTML = `<!doctype html><html lang="hi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Privacy Policy | Raghav Jyotish Sansthan</title><style>body{font-family:system-ui;max-width:900px;margin:auto;padding:30px;line-height:1.7;color:#2b211c;background:#fff9ef}a{color:#7b1e0c}h1,h2{color:#65170c}</style><h1>Privacy Policy</h1><p><b>Raghav Jyotish Sansthan</b> आपकी booking enquiry के लिए नाम, मोबाइल, पता, सेवा, तारीख और अन्य जानकारी प्राप्त कर सकता है।</p><h2>जानकारी का उपयोग</h2><p>जानकारी का उपयोग booking पर चर्चा, सेवा की पुष्टि और आपसे संपर्क करने के लिए किया जाता है।</p><h2>भुगतान</h2><p>UPI भुगतान किसी UPI application के माध्यम से होता है। वेबसाइट आपसे UPI PIN, OTP या password नहीं मांगती।</p><h2>संपर्क</h2><p>WhatsApp: 7607577210<br>Phone: 8707232607<br>Email: astroraghav355@gmail.com</p><p><a href="index.html">← मुख्य वेबसाइट</a></p></html>`;

const TERMS_HTML = `<!doctype html><html lang="hi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Terms & Conditions | Raghav Jyotish Sansthan</title><style>body{font-family:system-ui;max-width:900px;margin:auto;padding:30px;line-height:1.7;color:#2b211c;background:#fff9ef}a{color:#7b1e0c}h1,h2{color:#65170c}</style><h1>Terms & Conditions</h1><p>वेबसाइट पर दिखाई गई सेवाएँ booking enquiry के लिए हैं। सेवा की तारीख, समय, स्थान, सामग्री, दक्षिणा और अन्य शर्तें जजमान से चर्चा के बाद तय होंगी।</p><h2>ज्योतिषीय परामर्श</h2><p>ज्योतिष संबंधी जानकारी पारंपरिक/आध्यात्मिक मार्गदर्शन के रूप में दी जाती है और इसे निश्चित भविष्यवाणी या कानूनी/चिकित्सकीय/वित्तीय सलाह न माना जाए।</p><h2>Booking</h2><p>Booking request भेजना appointment की automatic guarantee नहीं है। पुष्टि WhatsApp/फोन पर की जाएगी।</p><p><a href="index.html">← मुख्य वेबसाइट</a></p></html>`;

// पेंटिंग जैसी डिवोशनल चक्र व कमल मण्डल बैकग्राउंड SVG पैटर्न
const CHAKRA_PATTERN_SVG = encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320" viewBox="0 0 320 320">
  <g fill="none" stroke="#9e5a16" stroke-opacity="0.09" stroke-width="1.2">
    <circle cx="160" cy="160" r="132" stroke-dasharray="5 4"/>
    <circle cx="160" cy="160" r="112"/>
    <circle cx="160" cy="160" r="84" stroke-dasharray="3 3"/>
    <circle cx="160" cy="160" r="52"/>
    <circle cx="160" cy="160" r="24"/>
    <path d="M160 28 L160 292 M28 160 L292 160 M67 67 L253 253 M253 67 L67 253"/>
    <path d="M160 48 Q188 104 160 160 Q132 104 160 48 Z"/>
    <path d="M160 272 Q188 216 160 160 Q132 216 160 272 Z"/>
    <path d="M48 160 Q104 132 160 160 Q104 188 48 160 Z"/>
    <path d="M272 160 Q216 132 160 160 Q216 188 272 160 Z"/>
    <path d="M81 81 Q136 105 160 160 Q105 136 81 81 Z"/>
    <path d="M239 239 Q184 215 160 160 Q215 184 239 239 Z"/>
    <path d="M239 81 Q215 136 160 160 Q184 105 239 81 Z"/>
    <path d="M81 239 Q105 184 160 160 Q136 215 81 239 Z"/>
    <polygon points="160,74 234,202 86,202" stroke-opacity="0.07"/>
    <polygon points="160,246 234,118 86,118" stroke-opacity="0.07"/>
  </g>
  <text x="160" y="167" text-anchor="middle" font-size="22" fill="#8b3f0e" fill-opacity="0.11" font-family="serif">ॐ</text>
</svg>`);

const INDEX_HTML = `<!doctype html>
<html lang="hi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#65170c">
<meta name="description" content="Raghav Jyotish Sansthan — आचार्य राहुल उपाध्याय जी (राघव जी), M.A. व्याकरणाचार्य, कर्मकांड एवं ज्योतिर्विद, श्रीधाम अयोध्या जी।">
<link rel="icon" href="/images/logo-emblem.png" type="image/png">
<title>Raghav Jyotish Sansthan | आचार्य राहुल उपाध्याय जी (राघव जी)</title>
<style>
:root{
  --maroon:#5e1309;--maroon-deep:#360904;--saffron:#b85b12;--gold:#d69b35;--gold-light:#ffe29a;
  --cream:#fff8eb;--paper:#fffdf7;--ink:#2b211c;--muted:#6d594b;--line:#e8cfa9;--green:#138a4b;
}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{
  margin:0;color:var(--ink);
  font-family:system-ui,-apple-system,"Noto Sans Devanagari","Nirmala UI",sans-serif;line-height:1.65;
  background-color:#fdf2dd;
  background-image:
    radial-gradient(circle at 12% 18%,rgba(232,162,56,.16),transparent 42%),
    radial-gradient(circle at 88% 36%,rgba(168,54,18,.11),transparent 45%),
    radial-gradient(circle at 20% 72%,rgba(218,145,42,.15),transparent 46%),
    radial-gradient(circle at 84% 88%,rgba(140,34,14,.10),transparent 40%),
    url("data:image/svg+xml,${CHAKRA_PATTERN_SVG}");
  background-size:auto,auto,auto,auto,320px 320px;
  background-attachment:fixed;
}
a{text-decoration:none;color:inherit}
button,input,select,textarea{font:inherit}
button{cursor:pointer}
[hidden]{display:none !important}

.top{background:#3a0c06;color:#f8dfb2;padding:8px 5%;display:flex;justify-content:space-between;align-items:center;font-size:13px;border-bottom:1px solid #d69b3544}
.top a{color:#ffe8bf;margin-left:18px;font-weight:700}
.top a:hover{color:#ffd06b}

header{position:sticky;top:0;z-index:50;background:rgba(255,247,232,.94);backdrop-filter:blur(14px);border-bottom:2px solid #e6c48c;display:flex;align-items:center;justify-content:space-between;padding:10px 5%;box-shadow:0 6px 24px #45100812}
.logo{display:flex;align-items:center;gap:12px;color:var(--maroon)}
.logo-img{width:54px;height:54px;border-radius:50%;object-fit:contain;filter:drop-shadow(0 3px 8px #5e130933);flex:0 0 auto}
.logo strong{display:block;font:800 19px Georgia,serif;letter-spacing:.5px;line-height:1.1}
.logo small{display:block;color:#94631f;font-size:11px;font-weight:800;margin-top:2px}
nav{display:flex;gap:22px;font-weight:800;font-size:14px;color:#573a2c}
nav a{position:relative;padding:4px 0}
nav a:hover{color:var(--saffron)}
nav a::after{content:"";position:absolute;left:0;right:0;bottom:0;height:2px;background:var(--gold);transform:scaleX(0);transition:.2s}
nav a:hover::after{transform:scaleX(1)}
.hamb{display:none;border:0;background:transparent;font-size:28px;color:var(--maroon)}

/* HERO WITH PAINTED CHAKRA / ZODIAC AURA */
.hero{
  position:relative;overflow:hidden;min-height:660px;padding:64px 7%;
  display:grid;grid-template-columns:1.15fr .85fr;gap:40px;align-items:center;
  color:#fff3da;
  background:
    radial-gradient(circle at 75% 44%,rgba(237,169,62,.88),rgba(176,63,16,.92) 34%,rgba(94,18,9,.97) 68%,#320703)
}
.hero-chakra{
  position:absolute;right:-110px;top:50%;transform:translateY(-50%);width:740px;height:740px;pointer-events:none;opacity:.22;
  animation:spinChakra 90s linear infinite
}
.hero-chakra-left{
  position:absolute;left:-200px;bottom:-220px;width:520px;height:520px;pointer-events:none;opacity:.12
}
@keyframes spinChakra{from{transform:translateY(-50%) rotate(0deg)}to{transform:translateY(-50%) rotate(360deg)}}
.hero-copy{position:relative;z-index:2;max-width:680px}
.eyebrow,.kicker{font-size:12px;letter-spacing:1.4px;text-transform:uppercase;font-weight:900;color:#9d5b10}
.hero .eyebrow{display:inline-flex;align-items:center;gap:8px;padding:6px 14px;border-radius:999px;background:#ffffff18;border:1px solid #ffd78f55;color:#ffe29d}
.hero h1{font:800 clamp(38px,5.6vw,66px)/1.04 Georgia,serif;margin:16px 0 8px;text-shadow:0 4px 22px #0005}
.hero h2{font:700 clamp(22px,2.8vw,30px) Georgia,serif;color:#ffd681;margin:0}
.hero .qual{font-weight:800;font-size:17px;color:#ffe8c2;margin:8px 0 12px}
.hero .desc{font-size:17px;color:#ffedcf;max-width:600px}
.actions{display:flex;gap:12px;flex-wrap:wrap;margin:26px 0 22px}
.btn{border:0;border-radius:11px;padding:13px 22px;font-weight:900;display:inline-flex;align-items:center;justify-content:center;gap:8px;transition:.2s}
.btn:hover{transform:translateY(-2px)}
.primary{background:linear-gradient(135deg,#f5c967,#ba6f12);color:#351006;box-shadow:0 10px 26px #00000038}
.ghost{border:1px solid #f1cc87;background:#ffffff16;color:white}
.hero-badges{display:flex;flex-wrap:wrap;gap:12px;color:#f6d8a8;font-size:13px;font-weight:700}
.hero-badges span{background:#2d070477;border:1px solid #f1cc8744;padding:6px 12px;border-radius:999px}

.hero-visual{position:relative;z-index:2;width:min(390px,82vw);justify-self:center}
.hero-frame{
  position:relative;border-radius:210px 210px 26px 26px;padding:8px;
  background:linear-gradient(160deg,#ffe39e,#b47318,#681b0c);
  box-shadow:0 28px 75px #0007
}
.hero-frame img.portrait{
  display:block;width:100%;aspect-ratio:3/4;object-fit:cover;object-position:center top;
  border-radius:202px 202px 20px 20px;background:#4e1209
}
.hero-emblem{
  position:absolute;top:-16px;right:-16px;width:96px;height:96px;border-radius:50%;
  background:radial-gradient(circle,#fff5da,#f0c76e);padding:4px;
  box-shadow:0 10px 28px #0006;border:2px solid #fff3cf
}
.hero-emblem img{width:100%;height:100%;object-fit:contain;border-radius:50%}
.photo-tag{
  position:absolute;bottom:18px;left:18px;right:18px;
  background:rgba(49,10,5,.9);backdrop-filter:blur(8px);
  border:1px solid #d49a3c;border-radius:14px;padding:11px 15px;text-align:center
}
.photo-tag b{display:block;font-size:15px;color:#ffe4a6}
.photo-tag span{display:block;font-size:12px;color:#efcf9d}

.strip{
  padding:18px 7%;background:linear-gradient(90deg,rgba(255,237,204,.95),rgba(255,224,172,.95),rgba(255,237,204,.95));
  border-block:2px solid #dfb777;display:flex;justify-content:space-between;align-items:center;gap:20px;flex-wrap:wrap
}
.strip-left{display:flex;gap:14px;align-items:center}
.strip-emblem{width:48px;height:48px;border-radius:50%;object-fit:contain;filter:drop-shadow(0 2px 6px #5e130933)}
.strip b,.strip small{display:block}
.strip b{color:#5a140a;font-size:16px}
.strip small{color:#765f51;font-size:13px}
.mini{padding:10px 18px;border:1px solid #a96a17;border-radius:9px;font-weight:900;color:#782e08;background:#fff8ea;display:inline-block}
.mini:hover{background:#65170c;color:#ffe2a9;border-color:#65170c}

section{padding:74px 7%;position:relative}
.head{max-width:780px;margin-bottom:36px}
.head.center{text-align:center;margin-inline:auto}
.head h2{font:800 clamp(28px,4vw,44px)/1.12 Georgia,serif;color:#5e180d;margin:8px 0 12px}
.head p{color:var(--muted);margin:0}

.painted-section{
  background:linear-gradient(180deg,rgba(255,248,233,.72),rgba(255,241,214,.85),rgba(255,248,233,.72));
  border-block:1px solid #e7ca9c
}
.tinted{
  background:linear-gradient(180deg,rgba(255,233,196,.78),rgba(255,243,218,.82));
  border-block:2px solid #e3bd82
}

.about{display:grid;grid-template-columns:.76fr 1.24fr;gap:52px;align-items:center}
.about-photo-wrap{position:relative;max-width:360px;width:100%;margin:auto}
.about-photo-wrap img{
  display:block;width:100%;aspect-ratio:9/15;object-fit:cover;object-position:center;
  border-radius:22px;border:5px solid #e7c07b;box-shadow:18px 18px 0 #e9c58e,0 20px 45px #4e120922;background:#32100a
}
.about-caption{
  position:absolute;bottom:14px;left:14px;right:14px;
  background:rgba(41,9,5,.9);border:1px solid #d69b35;color:#ffe3a4;
  padding:8px 12px;border-radius:10px;font-size:12px;font-weight:800;text-align:center
}
.about-card{
  background:rgba(255,253,248,.94);backdrop-filter:blur(6px);
  border:2px solid #e2be84;border-radius:22px;padding:30px;
  box-shadow:0 16px 40px #5e130912;position:relative;overflow:hidden
}
.about-card::after{
  content:"ॐ";position:absolute;right:18px;top:6px;font:90px serif;color:#c98a2c;opacity:.09;pointer-events:none
}
.about-text h3{font:800 clamp(28px,3.4vw,38px) Georgia,serif;color:var(--maroon);margin:6px 0 4px}
.aka-tag{
  display:inline-block;padding:4px 12px;border-radius:999px;background:#fff0d1;border:1px solid #dfad55;
  color:#7a330a;font-size:13px;font-weight:800;margin-bottom:8px
}
.lead{color:#9a5812;font-weight:900;font-size:15px;margin:4px 0 12px}
.bio-text{font-size:15px;color:#3d2f26;margin:0 0 14px;line-height:1.75}
.edu-box{
  margin:14px 0;padding:14px 16px;border-left:4px solid #b85b12;
  background:#fff6e5;border-radius:0 12px 12px 0;font-size:14px;color:#4f3c31;line-height:1.7
}
.facts{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:18px 0}
.fact{padding:14px;border:1px solid var(--line);border-radius:12px;background:#fffaf0}
.fact b,.fact span{display:block}
.fact b{color:#5e180d;font-size:13px}
.fact span{font-size:13px;color:var(--muted)}

.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:17px}
.card{
  background:rgba(255,253,248,.94);border:1px solid #e4c493;border-radius:16px;padding:22px;
  display:flex;flex-direction:column;min-height:245px;transition:.2s;position:relative;overflow:hidden
}
.card::before{content:"";position:absolute;top:0;left:0;right:0;height:3px;background:linear-gradient(90deg,#d69b35,#7d1f0e,#d69b35);opacity:.75}
.card:hover{transform:translateY(-4px);box-shadow:0 16px 32px #6b260d18}
.icon{width:50px;height:50px;border-radius:50%;background:linear-gradient(135deg,#731b0f,#4a0e06);color:#ffd67f;display:grid;place-items:center;font-size:24px;box-shadow:0 6px 14px #5e130926}
.card h3{font:800 20px Georgia,serif;color:#65190e;margin:13px 0 6px}
.card p{font-size:13px;color:var(--muted);margin:0 0 16px}
.card-actions{margin-top:auto;display:flex;gap:8px}
.outline{border:1px solid #ad721f;background:transparent;color:#873c0e;border-radius:8px;padding:9px 12px;font-weight:900;font-size:12px}
.outline:hover{background:#fff1d6}
.smallbtn{padding:9px 13px;font-size:12px;border-radius:8px}

.jgrid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
.jcard{background:rgba(255,253,248,.94);border:1px solid #e4c493;border-radius:15px;padding:22px;display:flex;flex-direction:column;transition:.2s}
.jcard:hover{transform:translateY(-3px);box-shadow:0 12px 26px #6b260d12}
.jcard .symbol{width:46px;height:46px;border-radius:12px;background:#fff1d6;border:1px solid #e6c690;display:grid;place-items:center;font-size:24px;color:#8d450c}
.jcard h3{font:800 21px Georgia,serif;color:#671c0f;margin:12px 0 6px}
.jcard p{font-size:13px;color:var(--muted);margin:0 0 16px}
.jcard button{margin-top:auto;align-self:flex-start}

.booking-wrap{
  background:radial-gradient(circle at 20% 20%,#8b2710,#4b1006 60%,#2e0703);
  color:white;position:relative;overflow:hidden
}
.booking-chakra-bg{
  position:absolute;left:-140px;top:-120px;width:540px;height:540px;opacity:.11;pointer-events:none
}
.booking{
  position:relative;z-index:2;max-width:1180px;margin:auto;background:rgba(255,252,245,.97);color:var(--ink);
  border-radius:24px;padding:38px;display:grid;grid-template-columns:.82fr 1.18fr;gap:42px;
  box-shadow:0 28px 70px #25070366;border:2px solid #d69b3588
}
.booking h2{font:800 clamp(28px,3.2vw,38px)/1.12 Georgia,serif;color:#64190e;margin:8px 0 12px}
.adv-pill{
  display:inline-flex;align-items:center;gap:8px;margin:8px 0 14px;
  padding:8px 14px;border-radius:10px;background:#fff2d6;border:1px solid #dfa847;
  color:#63170b;font-weight:900;font-size:14px
}
.steps{display:grid;gap:12px;margin-top:20px}
.step{display:flex;gap:12px;align-items:center;background:#fffaf0;padding:10px 12px;border-radius:11px;border:1px solid #f0dfc2}
.step b{width:34px;height:34px;flex:0 0 auto;border-radius:50%;display:grid;place-items:center;background:var(--maroon);color:#ffd47c;font-size:13px}
.booking-panel{display:grid;gap:16px}
.form{display:grid;gap:12px}
.form label{font-size:12px;font-weight:900;color:#64493b}
.form input,.form textarea,.form select{width:100%;margin-top:5px;border:1px solid #ddc5a6;border-radius:9px;padding:11px 12px;background:white;outline:none}
.form input:focus,.form textarea:focus,.form select:focus{border-color:#a96718;box-shadow:0 0 0 3px #a9671818}
.two{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.form .consent{display:flex;align-items:flex-start;gap:9px;font-size:12px;font-weight:700;color:#64493b}
.form .consent input[type="checkbox"]{width:auto;flex:0 0 auto;margin:4px 0 0}
.full{width:100%}

.booking-status{margin-top:6px;padding:16px;border:1px solid #82bf91;border-radius:12px;background:#effaf1;color:#244d2e}
.booking-status.error{border-color:#d88b8b;background:#fff1f1;color:#751c1c}
.booking-status p{margin:6px 0 0;font-size:13px}

.upi-box{margin-top:4px;padding:22px;border:2px solid #d69b35;border-radius:18px;background:#fff8ea;display:grid;gap:14px;text-align:center}
.upi-head{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;border-bottom:1px solid #ead7bb;padding-bottom:10px}
.upi-amt{font-size:28px;font-weight:900;color:var(--maroon)}
.upi-qr{width:225px;height:225px;margin:auto;border:6px solid white;border-radius:14px;box-shadow:0 8px 24px #0002;background:white;object-fit:contain}
.upi-ids{display:grid;gap:8px;text-align:left;background:white;padding:12px;border-radius:10px;border:1px solid var(--line);font-size:13px}
.upi-row{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
.copy-btn{border:1px solid #ad721f;background:#fff4df;color:#65170c;border-radius:6px;padding:5px 11px;font-size:11px;font-weight:900}
.upi-app-btn{background:linear-gradient(135deg,#1b8f4c,#0e6331);color:white;border-radius:10px;padding:13px 18px;font-weight:900;display:inline-flex;align-items:center;justify-content:center;gap:8px}
.upi-note{font-size:12px;color:#6d5646;margin:0}

.receipt-box{
  padding:24px;border:2px solid #1b8f4c;border-radius:18px;
  background:linear-gradient(180deg,#effbf3,#ffffff);display:grid;gap:14px
}
.receipt-top{display:flex;align-items:center;gap:12px;border-bottom:1px dashed #9dd3b1;padding-bottom:12px}
.receipt-tick{width:46px;height:46px;border-radius:50%;background:#138a4b;color:white;display:grid;place-items:center;font-size:24px;font-weight:900;flex:0 0 auto}
.receipt-top h3{margin:0;font:800 22px Georgia,serif;color:#0e5e33}
.receipt-top small{color:#2c6b48;font-weight:700}
.receipt-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;background:white;padding:14px;border-radius:12px;border:1px solid #cde8d7;font-size:13px}
.receipt-grid div b{display:block;font-size:11px;color:#6c7d72}
.receipt-actions{display:flex;gap:10px;flex-wrap:wrap}

.social{padding-bottom:65px}
.social-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;max-width:1000px;margin:auto}
.social-card{display:flex;align-items:center;gap:13px;border:1px solid #e4c493;border-radius:14px;padding:18px;background:rgba(255,253,248,.94);transition:.2s}
.social-card:hover{transform:translateY(-3px);box-shadow:0 12px 24px #6b260d12}
.social-icon{width:44px;height:44px;border-radius:50%;background:var(--maroon);color:#ffd67e;display:grid;place-items:center;font-weight:900;font-size:20px}
.social-card b,.social-card small{display:block}
.social-card small{color:#7d6657;font-size:12px}

footer{background:#350b05;color:#eed7b0;border-top:3px solid #d69b35}
.footer{padding:50px 7%;display:grid;grid-template-columns:2fr 1fr 1fr;gap:40px}
.footer a,.footer p{display:block;color:#d8bd96;font-size:13px;margin:7px 0}
.footer h4{color:#ffd47d;margin:0 0 10px}
.copyright{text-align:center;border-top:1px solid #ffffff16;padding:14px;font-size:12px;color:#c9a87d}
.secret-trigger{background:transparent;border:0;color:inherit;padding:0 5px;font-size:14px;opacity:.55}

.float{position:fixed;right:18px;bottom:18px;z-index:70;width:58px;height:58px;border:0;border-radius:50%;background:var(--green);color:white;font-size:28px;display:grid;place-items:center;box-shadow:0 10px 26px #0004}
.modal{display:none;position:fixed;z-index:100;inset:0;background:#210904bd;align-items:center;justify-content:center;padding:20px}
.modal.show{display:flex}
.modal-box{position:relative;background:var(--paper);max-width:620px;width:100%;max-height:90vh;overflow-y:auto;border-radius:18px;padding:30px;box-shadow:0 30px 80px #0007}
.close{position:absolute;right:13px;top:8px;background:transparent;border:0;font-size:32px;color:#78361f}
.modal h2{font:800 30px Georgia,serif;color:#63190e;margin:7px 0}
.modal li,.modal p{color:var(--muted);font-size:14px}
.toast{position:fixed;left:50%;bottom:25px;transform:translate(-50%,20px);opacity:0;z-index:120;background:#32100a;color:#ffe7bc;padding:12px 17px;border-radius:9px;transition:.25s;pointer-events:none}
.toast.show{opacity:1;transform:translate(-50%,0)}

.admin-modal .modal-box{max-width:1060px;background:#fffaf2}
.admin-top{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;border-bottom:1px solid var(--line);padding-bottom:14px;margin-bottom:16px}
.admin-stats{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:16px}
.stat-box{background:white;border:1px solid var(--line);border-radius:12px;padding:12px 14px}
.stat-box small{display:block;font-size:11px;color:var(--muted);font-weight:700}
.stat-box b{font-size:22px;color:var(--maroon)}
.admin-tools{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px;align-items:center}
.admin-tools input{flex:1;min-width:200px;border:1px solid #ddc5a6;border-radius:8px;padding:9px 12px;background:white}
.filter-btn{border:1px solid var(--line);background:white;border-radius:999px;padding:6px 13px;font-size:12px;font-weight:800;color:#6e4030}
.filter-btn.active{background:var(--maroon);color:#ffe2a9;border-color:var(--maroon)}
.admin-list{display:grid;gap:12px;max-height:54vh;overflow-y:auto}
.b-card{background:white;border:1px solid var(--line);border-radius:14px;padding:16px;display:grid;gap:10px}
.b-head{display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:8px}
.badges{display:flex;gap:6px;flex-wrap:wrap}
.badge{font-size:11px;font-weight:800;padding:4px 9px;border-radius:999px}
.badge.paid{background:#e3f8ea;color:#116b35}
.badge.pending{background:#fff3d6;color:#915800}
.badge.accepted{background:#dbeafe;color:#1e40af}
.badge.completed{background:#d1fae5;color:#065f46}
.badge.cancelled{background:#f3f4f6;color:#4b5563}
.b-meta{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;font-size:12px;color:#55443a;background:#fffbf4;padding:10px;border-radius:9px;border:1px solid #f2e4ce}
.b-actions{display:flex;gap:8px;flex-wrap:wrap}
.b-btn{border:0;border-radius:8px;padding:7px 12px;font-size:12px;font-weight:800}
.b-accept{background:#138a4b;color:white}
.b-wa{background:#25d366;color:#08381a}
.b-complete{background:#65170c;color:#ffe2a9}
.b-cancel{background:#eee2d0;color:#5c3d2e}
.b-del{background:#fee2e2;color:#991b1b}

@media print{
  header,.top,.hero,.strip,#about,#puja,#jyotish,.social,footer,.float,.booking>div:first-child{display:none !important}
  .booking-wrap{background:white !important;padding:0 !important}
  .booking{box-shadow:none !important;border:0 !important;grid-template-columns:1fr !important}
}
@media(max-width:1000px){
  .hero{grid-template-columns:1fr;text-align:center}
  .hero-copy{margin:auto}
  .hero-visual{grid-row:1;margin-bottom:20px}
  .actions,.hero-badges{justify-content:center}
  .cards{grid-template-columns:repeat(2,1fr)}
  .about{grid-template-columns:1fr}
  .booking{grid-template-columns:1fr}
  .jgrid{grid-template-columns:repeat(2,1fr)}
  .admin-stats{grid-template-columns:repeat(2,1fr)}
  .b-meta{grid-template-columns:1fr 1fr}
}
@media(max-width:720px){
  .top{justify-content:center}.top>span{display:none}
  .hamb{display:block}
  nav{display:none;position:absolute;top:100%;left:0;right:0;background:var(--cream);padding:15px 5%;flex-direction:column;border-bottom:1px solid var(--line)}
  nav.open{display:flex}
  .cards,.jgrid,.social-grid,.facts,.two,.b-meta,.receipt-grid{grid-template-columns:1fr}
  .booking{padding:22px}
  .footer{grid-template-columns:1fr}
  .hero-emblem{width:76px;height:76px;top:-10px;right:-6px}
}
</style>
</head>
<body>
<div class="top">
  <span>श्रीमते रामानुजाय नमः • श्रीधाम अयोध्या जी, उत्तर प्रदेश</span>
  <div><a href="tel:+918707232607">📞 8707232607</a><a href="https://wa.me/917607577210" target="_blank" rel="noopener noreferrer">WhatsApp</a></div>
</div>

<header>
  <a class="logo" href="#home">
    <img class="logo-img" src="/images/logo-emblem.png" alt="Raghav Jyotish Sansthan Logo">
    <span><strong>RAGHAV JYOTISH SANSTHAN</strong><small>ज्योतिष • कर्मकांड • वैदिक परामर्श</small></span>
  </a>
  <button class="hamb" id="hamb" type="button" aria-label="मेन्यू खोलें" aria-expanded="false">☰</button>
  <nav id="nav">
    <a href="#home">Home</a>
    <a href="#about">About</a>
    <a href="#puja">पूजा सेवाएँ</a>
    <a href="#jyotish">ज्योतिष</a>
    <a href="#booking">Booking</a>
    <a href="#contact">Contact</a>
  </nav>
</header>

<main id="home">
<section class="hero">
  <svg class="hero-chakra" viewBox="0 0 400 400" aria-hidden="true">
    <g fill="none" stroke="#ffd88d" stroke-width="1.4">
      <circle cx="200" cy="200" r="190" stroke-dasharray="6 4"/>
      <circle cx="200" cy="200" r="165"/>
      <circle cx="200" cy="200" r="130" stroke-dasharray="3 4"/>
      <circle cx="200" cy="200" r="90"/>
      <circle cx="200" cy="200" r="46"/>
      <path d="M200 10 L200 390 M10 200 L390 200 M65 65 L335 335 M335 65 L65 335"/>
      <polygon points="200,35 342,282 58,282"/>
      <polygon points="200,365 342,118 58,118"/>
      <path d="M200 35 Q235 118 200 200 Q165 118 200 35 Z"/>
      <path d="M200 365 Q235 282 200 200 Q165 282 200 365 Z"/>
      <path d="M35 200 Q118 165 200 200 Q118 235 35 200 Z"/>
      <path d="M365 200 Q282 165 200 200 Q282 235 365 200 Z"/>
    </g>
  </svg>
  <svg class="hero-chakra-left" viewBox="0 0 300 300" aria-hidden="true">
    <g fill="none" stroke="#ffd88d" stroke-width="1.5">
      <circle cx="150" cy="150" r="135" stroke-dasharray="5 5"/>
      <circle cx="150" cy="150" r="95"/>
      <polygon points="150,30 254,210 46,210"/>
      <polygon points="150,270 254,90 46,90"/>
    </g>
  </svg>

  <div class="hero-copy">
    <div class="eyebrow">🔱 वैदिक परंपरा • ज्योतिष • कर्मकांड</div>
    <h1>Raghav Jyotish Sansthan</h1>
    <h2>आचार्य राहुल उपाध्याय जी (राघव जी)</h2>
    <p class="qual">स्नातकोत्तर (व्याकरणाचार्य) • पीएचडी शोधार्थी • कर्मकांड एवं ज्योतिर्विद</p>
    <p class="desc">अयोध्या धाम की पावन गुरु-परंपरा से दीक्षित — भारत के विभिन्न स्थानों पर शास्त्रसम्मत यज्ञ-अनुष्ठान, गृह प्रवेश, धार्मिक पूजन एवं ज्योतिष परामर्श। किसी भी सेवा की बुकिंग मात्र ₹${ADVANCE_BOOKING_INR} एडवांस पेमेंट से तुरंत कन्फर्म करें।</p>
    <div class="actions">
      <a class="btn primary" href="#booking">₹${ADVANCE_BOOKING_INR} एडवांस में बुक करें →</a>
      <a class="btn ghost" href="https://wa.me/917607577210" target="_blank" rel="noopener noreferrer">WhatsApp पर संपर्क</a>
    </div>
    <div class="hero-badges">
      <span>✓ संपूर्ण भारत में वैदिक पूजन</span>
      <span>✓ अयोध्या धाम गुरु परंपरा</span>
      <span>✓ ₹${ADVANCE_BOOKING_INR} एडवांस पेमेंट पर तुरंत स्वीकृति</span>
    </div>
  </div>
  <div class="hero-visual">
    <div class="hero-frame">
      <img class="portrait" src="/images/hero-acharya.jpeg" alt="आचार्य राहुल उपाध्याय जी (राघव जी)">
      <div class="hero-emblem"><img src="/images/logo-emblem.png" alt="Raghav Jyotish Sansthan Emblem"></div>
      <div class="photo-tag"><b>आचार्य राहुल उपाध्याय जी (राघव जी)</b><span>श्रीधाम अयोध्या जी • ज्योतिष एवं कर्मकांड</span></div>
    </div>
  </div>
</section>

<div class="strip">
  <div class="strip-left">
    <img class="strip-emblem" src="/images/logo-emblem.png" alt="Sansthan Emblem">
    <span><b>सनातन परंपरा के साथ वैदिक अनुष्ठान</b><small>सभी पूजा व ज्योतिष सेवाओं की बुकिंग मात्र ₹${ADVANCE_BOOKING_INR} एडवांस शुल्क के साथ तुरंत स्वीकार की जाती है</small></span>
  </div>
  <a class="mini" href="#booking">अपॉइंटमेंट लें →</a>
</div>

<section id="about" class="painted-section">
  <div class="head">
    <span class="kicker">हमारे बारे में</span>
    <h2>परंपरा, श्रद्धा और शास्त्रीय मार्गदर्शन</h2>
    <p>Raghav Jyotish Sansthan का उद्देश्य पूजा-पाठ, यज्ञ-अनुष्ठान और ज्योतिष संबंधी सेवाओं के लिए प्रमाणिक व शास्त्रसम्मत मार्गदर्शन उपलब्ध कराना है।</p>
  </div>
  <div class="about">
    <div class="about-photo-wrap">
      <img src="/images/about-temple.png" alt="आचार्य राहुल उपाध्याय जी (राघव जी)">
      <div class="about-caption">श्रीधाम अयोध्या जी की गुरु-परंपरा • वैदिक कर्मकांड एवं ज्योतिष</div>
    </div>
    <div class="about-text about-card">
      <span class="kicker">श्री अयोध्या धाम • आचार्य परिचय</span>
      <h3>आचार्य राहुल उपाध्याय जी</h3>
      <span class="aka-tag">🙏 श्रद्धालुओं द्वारा स्नेहपूर्वक संबोधित: "राघव जी"</span>
      <p class="lead">स्नातकोत्तर (M.A. व्याकरणाचार्य) • पीएचडी (Ph.D.) तैयारी • कर्मकांड एवं ज्योतिर्विद</p>
      <p class="bio-text">मेरा नाम राहुल उपाध्याय है, और श्रद्धालु मुझे स्नेहपूर्वक राघव जी कहकर पुकारते हैं। कर्मकांड और ज्योतिष का गहन अध्ययन करने के साथ-साथ मुझे हमारी धार्मिक परंपराओं और विधि-विधानों की भी अच्छी समझ है। मैंने स्नातकोत्तर शिक्षा पूर्ण की है और वर्तमान में पीएचडी की तैयारी कर रहा हूँ।</p>
      <div class="edu-box">
        <b>गुरु-परंपरा एवं सेवा संकल्प:</b><br>
        अयोध्या धाम के पूज्य गुरुदेव से शिक्षा-दीक्षा प्राप्त करना मेरे जीवन का बड़ा सौभाग्य है, और अनेक संत-महात्माओं का स्नेह व आशीर्वाद मुझे निरंतर प्रेरित करता है। इसी श्रद्धा और समर्पण के साथ मैं भारत के विभिन्न स्थानों पर यज्ञ-अनुष्ठान, गृह प्रवेश और अन्य धार्मिक पूजन विधिपूर्वक संपन्न कराता हूँ। मेरा प्रयास रहता है कि हर पूजा अपने पारंपरिक विधान, श्रद्धा और यजमान की आवश्यकताओं के अनुरूप पूरी गरिमा के साथ संपन्न हो।
      </div>
      <div class="facts">
        <div class="fact"><b>स्थान व कार्यक्षेत्र</b><span>श्रीधाम अयोध्या जी (संपूर्ण भारत में पूजन एवं अनुष्ठान)</span></div>
        <div class="fact"><b>शिक्षा एवं अध्ययन</b><span>स्नातकोत्तर (M.A. व्याकरणाचार्य), पीएचडी तैयारी</span></div>
        <div class="fact"><b>गुरु-दीक्षा</b><span>अयोध्या धाम के पूज्य गुरुदेव से शिक्षा-दीक्षा प्राप्त</span></div>
        <div class="fact"><b>भाषा</b><span>Hindi + English + Sanskrit + Nepali + Bhojpuri</span></div>
      </div>
      <a class="mini" href="#contact">संपर्क विवरण →</a>
    </div>
  </div>
</section>

<section id="puja" class="tinted">
  <div class="head center">
    <span class="kicker">पूजा एवं कर्मकांड</span>
    <h2>अपनी आवश्यकता की सेवा चुनें</h2>
    <p>किसी भी पूजा का विवरण देखें और ₹${ADVANCE_BOOKING_INR} एडवांस बुकिंग शुल्क के साथ अपनी तिथि आरक्षित करें।</p>
  </div>
  <div class="cards" id="services"></div>
</section>

<section id="jyotish" class="painted-section">
  <div class="head">
    <span class="kicker">ज्योतिष सेवाएँ</span>
    <h2>आपके प्रश्नों के लिए ज्योतिष परामर्श</h2>
    <p>जन्म विवरण के आधार पर व्यक्तिगत परामर्श और शुभ समय के चयन में शास्त्रीय मार्गदर्शन।</p>
  </div>
  <div class="jgrid" id="jservices"></div>
</section>

<section id="booking" class="booking-wrap">
  <svg class="booking-chakra-bg" viewBox="0 0 300 300" aria-hidden="true">
    <g fill="none" stroke="#ffd88d" stroke-width="1.5">
      <circle cx="150" cy="150" r="140" stroke-dasharray="6 4"/>
      <circle cx="150" cy="150" r="105"/>
      <circle cx="150" cy="150" r="65"/>
      <polygon points="150,25 258,212 42,212"/>
      <polygon points="150,275 258,88 42,88"/>
    </g>
  </svg>
  <div class="booking">
    <div>
      <span class="kicker">ऑनलाइन एडवांस बुकिंग (UPI / QR)</span>
      <h2>पूजा या ज्योतिष सेवा बुक करें</h2>
      <div class="adv-pill">🙏 एडवांस बुकिंग शुल्क: ₹${ADVANCE_BOOKING_INR} (सभी सेवाओं के लिए)</div>
      <p>किसी भी पूजा या परामर्श को बुक करने के लिए ₹${ADVANCE_BOOKING_INR} का एडवांस पेमेंट करना अनिवार्य है। पेमेंट पूरा होते ही आपकी बुकिंग तुरंत स्वीकार (Accepted) कर ली जाएगी।</p>
      <div class="steps">
        <div class="step"><b>01</b><span>अपना नाम, मोबाइल, सेवा, जन्म विवरण व पता भरें</span></div>
        <div class="step"><b>02</b><span>₹${ADVANCE_BOOKING_INR} का QR स्कैन करें या UPI App से पेमेंट करें</span></div>
        <div class="step"><b>03</b><span>पेमेंट का UTR / Transaction नंबर दर्ज करें</span></div>
        <div class="step"><b>04</b><span>पेमेंट होते ही आपकी बुकिंग तुरंत Accept व कन्फर्म हो जाएगी</span></div>
      </div>
    </div>

    <div class="booking-panel">
      <form class="form" id="form">
        <label>नाम<input name="name" required placeholder="पूरा नाम"></label>
        <div class="two">
          <label>मोबाइल नंबर<input name="phone" required inputmode="tel" pattern="[0-9]{10}" maxlength="10" placeholder="10 अंकों का नंबर"></label>
          <label>सेवा चुनें<select name="service" id="serviceSelect" required></select></label>
        </div>
        <div class="two">
          <label>जन्म तिथि<input name="birthDate" type="date"></label>
          <label>जन्म समय<input name="birthTime" type="time"></label>
        </div>
        <label>जन्म स्थान<input name="birthPlace" placeholder="शहर, जिला, राज्य"></label>
        <label>पूरा पता<textarea name="address" rows="2" required placeholder="शहर, जिला, राज्य"></textarea></label>
        <label class="consent"><input type="checkbox" name="whatsappConsent" required><span>मैं इस बुकिंग से जुड़ी पुष्टि WhatsApp पर पाने के लिए सहमत हूँ।</span></label>
        <button class="btn primary full" id="payNowButton" type="submit">₹${ADVANCE_BOOKING_INR} एडवांस पेमेंट करें और बुक करें →</button>
      </form>

      <div class="upi-box" id="upiBox" hidden>
        <div class="upi-head">
          <div style="text-align:left"><span class="kicker">एडवांस बुकिंग पेमेंट</span><div><strong id="upiServiceLabel"></strong> (<span id="upiBookingNum"></span>)</div></div>
          <div class="upi-amt" id="upiAmtLabel">₹${ADVANCE_BOOKING_INR}</div>
        </div>
        <img class="upi-qr" id="upiQrImg" alt="UPI QR Code" onerror="this.src='/images/logo-emblem.png'">
        <a class="upi-app-btn" id="upiDeepLink" href="#">📱 मोबाइल UPI App (GPay / PhonePe / Paytm) से ₹${ADVANCE_BOOKING_INR} पेमेंट करें</a>
        <div class="upi-ids">
          <div class="upi-row"><span><b>UPI ID:</b> <span id="upiIdText"></span></span><button class="copy-btn" type="button" id="copyUpiId">Copy ID</button></div>
          <div class="upi-row"><span><b>UPI नंबर:</b> <span id="upiNumText"></span></span><button class="copy-btn" type="button" id="copyUpiNum">Copy नंबर</button></div>
          <div class="upi-row"><span><b>नाम:</b> <span id="upiPayeeText"></span></span></div>
        </div>
        <p class="upi-note">₹${ADVANCE_BOOKING_INR} का पेमेंट करने के बाद नीचे UTR / Transaction ID डालते ही आपकी बुकिंग तुरंत Accept हो जाएगी।</p>
        <form class="form" id="utrForm" style="text-align:left">
          <label>पेमेंट के बाद 12 अंकों का UTR / Transaction नंबर लिखें
            <input name="utr" id="utrInput" required minlength="8" maxlength="30" placeholder="उदाहरण: 412345678901">
          </label>
          <button class="btn primary full" id="utrSubmitBtn" type="submit">मैंने ₹${ADVANCE_BOOKING_INR} पेमेंट कर दिया — बुकिंग कन्फर्म करें ✓</button>
        </form>
      </div>

      <div class="receipt-box" id="receiptBox" hidden>
        <div class="receipt-top">
          <div class="receipt-tick">✓</div>
          <div>
            <h3>बुकिंग स्वीकार एवं कन्फर्म हो गई!</h3>
            <small>आपका ₹${ADVANCE_BOOKING_INR} एडवांस पेमेंट दर्ज कर लिया गया है</small>
          </div>
        </div>
        <div class="receipt-grid" id="receiptDetails"></div>
        <div class="receipt-actions">
          <button class="btn primary smallbtn" type="button" onclick="window.print()">रसीद प्रिंट / Save करें 🖨️</button>
          <a class="btn smallbtn" style="background:#25d366;color:#063618" id="receiptWaBtn" href="#" target="_blank" rel="noopener noreferrer">WhatsApp पर रसीद भेजें ✆</a>
          <button class="outline" type="button" id="newBookingBtn">नई बुकिंग करें</button>
        </div>
      </div>

      <div class="booking-status" id="bookingStatus" role="status" aria-live="polite" hidden><b id="bookingStatusTitle"></b><p id="bookingStatusText"></p></div>
    </div>
  </div>
</section>

<section class="social painted-section">
  <div class="head center"><span class="kicker">हमसे जुड़ें</span><h2>धार्मिक एवं ज्योतिषीय जानकारी</h2></div>
  <div class="social-grid">
    <a class="social-card" href="https://youtube.com/@astroraghav?si=DzU9wPMUh8kNwfOM" target="_blank" rel="noopener noreferrer"><span class="social-icon">▶</span><span><b>YouTube</b><small>@astroraghav</small></span></a>
    <a class="social-card" href="https://www.facebook.com/share/19LMvstt2a/" target="_blank" rel="noopener noreferrer"><span class="social-icon">f</span><span><b>Facebook</b><small>Raghav Jyotish Sansthan</small></span></a>
    <a class="social-card" href="https://www.instagram.com/the_rahul.pandit?stkn=MWJ2b3B1YTJkYTF1Ng==" target="_blank" rel="noopener noreferrer"><span class="social-icon">◎</span><span><b>Instagram</b><small>@the_rahul.pandit</small></span></a>
  </div>
</section>
</main>

<footer id="contact">
  <div class="footer">
    <div>
      <a class="logo" href="#home">
        <img class="logo-img" src="/images/logo-emblem.png" alt="Raghav Jyotish Sansthan">
        <span><strong style="color:#ffe5b5">RAGHAV JYOTISH SANSTHAN</strong><small style="color:#d6b074">ज्योतिष • कर्मकांड • वैदिक परामर्श</small></span>
      </a>
      <p>श्रीधाम अयोध्या जी, उत्तर प्रदेश</p>
    </div>
    <div>
      <h4>संपर्क</h4>
      <a href="tel:+918707232607">📞 8707232607</a>
      <a href="https://wa.me/917607577210" target="_blank" rel="noopener noreferrer">WhatsApp: 7607577210</a>
      <a href="mailto:astroraghav355@gmail.com">astroraghav355@gmail.com</a>
    </div>
    <div>
      <h4>जानकारी</h4>
      <a href="/privacy.html">Privacy Policy</a>
      <a href="/terms.html">Terms & Conditions</a>
      <a href="/refund.html">Refund / Cancellation</a>
    </div>
  </div>
  <div class="copyright">© <span id="year"></span> Raghav Jyotish Sansthan <button class="secret-trigger" id="adminSecretBtn" type="button" aria-label="Owner Access" title="Owner Login">•</button> RaghavJyotishSansthan.in</div>
</footer>

<a class="float" href="https://wa.me/917607577210" target="_blank" rel="noopener noreferrer" aria-label="WhatsApp">✆</a>

<div class="modal" id="modal">
  <div class="modal-box">
    <button class="close" id="close" type="button">×</button>
    <span class="kicker">सेवा विवरण</span>
    <h2 id="mt"></h2>
    <p id="md"></p>
    <ul id="ml"></ul>
    <button class="btn primary full" id="mb" type="button">₹${ADVANCE_BOOKING_INR} एडवांस में बुक करें →</button>
  </div>
</div>

<div class="modal admin-modal" id="adminModal" aria-hidden="true">
  <div class="modal-box">
    <button class="close" id="adminClose" type="button">×</button>
    <div id="adminLoginView">
      <span class="kicker">केवल संस्थान एडमिन के लिए</span>
      <h2 style="font-size:28px">Admin Login</h2>
      <p>बुकिंग और ₹${ADVANCE_BOOKING_INR} एडवांस UPI पेमेंट (UTR) देखने व प्रबंधित करने के लिए पासवर्ड दर्ज करें।</p>
      <form class="form" id="adminLoginForm">
        <label>एडमिन पासवर्ड<input type="password" id="adminPassInput" required placeholder="पासवर्ड दर्ज करें" autocomplete="current-password"></label>
        <button class="btn primary full" type="submit">लॉगिन करें →</button>
        <div class="booking-status error" id="adminLoginErr" hidden><p id="adminLoginErrText"></p></div>
      </form>
    </div>
    <div id="adminDashView" hidden>
      <div class="admin-top">
        <div><span class="kicker">Raghav Jyotish Sansthan</span><h2 style="font-size:26px;margin:2px 0">Admin Dashboard</h2><div id="adminDbBadge" style="font-size:12px;font-weight:800;margin-top:2px"></div></div>
        <div style="display:flex;gap:8px"><button class="outline" id="adminRefreshBtn" type="button">↻ Refresh</button><button class="outline" id="adminLogoutBtn" type="button">Logout</button></div>
      </div>
      <div class="admin-stats" id="adminStats"></div>
      <div class="admin-tools">
        <input id="adminSearch" type="search" placeholder="नाम, मोबाइल, UTR, बुकिंग नंबर खोजें…">
        <button class="filter-btn active" type="button" data-filter="all">सभी</button>
        <button class="filter-btn" type="button" data-filter="confirmed">Accepted & Paid</button>
        <button class="filter-btn" type="button" data-filter="pending_payment">Payment Pending</button>
        <button class="filter-btn" type="button" data-filter="completed">Completed</button>
      </div>
      <div class="admin-list" id="adminList"></div>
    </div>
  </div>
</div>

<div class="toast" id="toast"></div>

<script>
var ADVANCE_INR = ${ADVANCE_BOOKING_INR};
var services=[
  ["🔱","रुद्राभिषेक","भगवान शिव की विधिपूर्वक आराधना एवं अभिषेक।","रुद्राभिषेक में संकल्प, शिव पूजन और अभिषेक का पारंपरिक आयोजन यजमान की आवश्यकता के अनुसार किया जाता है।",["शिव पूजन एवं अभिषेक","संकल्प एवं मंत्र-पाठ","यजमान के अनुरूप आयोजन"]],
  ["🌺","दुर्गा सप्तशती पाठ","माँ भगवती की उपासना हेतु पाठ एवं अनुष्ठान।","दुर्गा सप्तशती पाठ एवं देवी उपासना का आयोजन परंपरा और यजमान के संकल्प के अनुसार।",["सप्तशती पाठ","देवी पूजन","संकल्प एवं अनुष्ठान"]],
  ["📖","श्रीमद् देवी भागवत","देवी भागवत कथा एवं धार्मिक आयोजन।","कथा आयोजन, पाठ, पूजन और संबंधित व्यवस्थाओं के लिए मार्गदर्शन।",["कथा आयोजन","देवी पूजन","आयोजन मार्गदर्शन"]],
  ["🪔","सत्यनारायण पूजा","श्रीहरि की आराधना एवं मंगलकामना।","सत्यनारायण व्रत कथा एवं पूजा का पारंपरिक आयोजन।",["पूजन","कथा पाठ","प्रसाद/समापन विधि"]],
  ["🚩","सुंदरकांड","श्री हनुमान जी की भक्ति एवं मंगलकामना।","सुंदरकांड पाठ, हनुमान पूजन, आरती और संकल्प का आयोजन।",["सुंदरकांड पाठ","हनुमान पूजन","आरती"]],
  ["🏠","गृह प्रवेश","नवीन गृह में वैदिक गृहप्रवेश संस्कार।","गृहप्रवेश, वास्तु पूजन और शुभ मुहूर्त संबंधी मार्गदर्शन।",["शुभ मुहूर्त","गृह पूजन","वास्तु अनुष्ठान"]],
  ["💍","विवाह एवं संस्कार","विवाह तथा विभिन्न वैदिक संस्कार।","विवाह, नामकरण, उपनयन आदि संस्कारों के लिए मुहूर्त एवं विधि संबंधी मार्गदर्शन।",["विवाह संस्कार","नामकरण","अन्य संस्कार"]],
  ["🕉️","पितृ कर्म एवं श्राद्ध","श्राद्ध, तर्पण एवं संबंधित कर्मकांड।","पितृ कर्म, श्राद्ध और तर्पण आदि के लिए पारंपरिक विधि एवं मार्गदर्शन।",["श्राद्ध एवं तर्पण","पिंडदान मार्गदर्शन","संकल्प एवं विधि"]],
  ["🔥","हवन एवं यज्ञ","विशेष संकल्प के अनुसार हवन एवं अनुष्ठान।","गृह शांति या विशेष संकल्प के लिए हवन/यज्ञ आयोजन।",["हवन","संकल्प","पूर्णाहुति"]],
  ["🌿","ग्रह शांति पूजा","पारंपरिक ग्रह शांति अनुष्ठान।","जन्म कुंडली/आवश्यकता के अनुसार ग्रह शांति से जुड़े पारंपरिक अनुष्ठान।",["कुंडली आधारित मार्गदर्शन","पूजन","मंत्र एवं हवन"]],
  ["📿","महामृत्युंजय जप","महामृत्युंजय मंत्र जप एवं अनुष्ठान।","महामृत्युंजय मंत्र के जप/अनुष्ठान का आयोजन संकल्प के अनुसार।",["मंत्र जप","संकल्प","हवन/पूर्णाहुति"]],
  ["🌸","नामकरण संस्कार","शिशु के नामकरण हेतु संस्कार एवं मुहूर्त।","नामकरण संस्कार के शुभ मुहूर्त और पारंपरिक विधि का मार्गदर्शन।",["नामकरण मुहूर्त","पूजन","संस्कार विधि"]],
  ["🌾","अन्नप्राशन संस्कार","शिशु के अन्नप्राशन संस्कार हेतु मार्गदर्शन।","शुभ मुहूर्त और पारंपरिक अन्नप्राशन विधि संबंधी सेवा।",["मुहूर्त","पूजन","संस्कार"]],
  ["🧿","वास्तु परामर्श","गृह/व्यवसाय स्थल के लिए वास्तु मार्गदर्शन।","उपलब्ध जानकारी के आधार पर पारंपरिक वास्तु संबंधी परामर्श।",["वास्तु परामर्श","दिशा संबंधी मार्गदर्शन","उपाय चर्चा"]]
];
var jservices=[
  ["☿","जन्म कुंडली","जन्म तिथि, समय और स्थान के आधार पर कुंडली परामर्श।"],
  ["♎","विवाह मिलान","विवाह संबंधी गुण-मिलान एवं ज्योतिषीय मार्गदर्शन।"],
  ["✦","शुभ मुहूर्त","विवाह, गृह प्रवेश, नामकरण और अन्य कार्यों के लिए मुहूर्त।"],
  ["☾","प्रश्न ज्योतिष","विशेष प्रश्नों के लिए व्यक्तिगत ज्योतिषीय मार्गदर्शन।"],
  ["☀","ग्रह शांति मार्गदर्शन","ग्रहों से संबंधित पारंपरिक उपाय एवं अनुष्ठान संबंधी सलाह।"],
  ["ॐ","संस्कार मुहूर्त","नामकरण, उपनयन और अन्य संस्कारों के शुभ समय का चयन।"],
  ["🙏","अन्य सेवाएं","अन्य धार्मिक अनुष्ठान, कर्मकांड एवं ज्योतिषीय परामर्श के लिए संपर्क करें।"]
];

var currentService="", activeBookingId="";
var servicesEl=document.getElementById("services"), select=document.getElementById("serviceSelect"), jEl=document.getElementById("jservices");
select.add(new Option("सेवा चुनें","",true,true));select.options[0].disabled=true;
services.forEach(function(s,i){
  servicesEl.insertAdjacentHTML("beforeend",'<article class="card"><div class="icon">'+s[0]+'</div><h3>'+s[1]+'</h3><p>'+(s[2]||"")+'</p><div class="card-actions"><button class="outline detail" type="button" data-i="'+i+'">विवरण</button><button class="btn primary smallbtn book" type="button" data-name="'+s[1]+'">बुक करें</button></div></article>');
  var o=document.createElement("option");o.value=s[1];o.textContent=s[1];select.append(o);
});
jservices.forEach(function(s){
  jEl.insertAdjacentHTML("beforeend",'<article class="jcard"><div class="symbol">'+s[0]+'</div><h3>'+s[1]+'</h3><p>'+(s[2]||"")+'</p><button class="outline book" type="button" data-name="'+s[1]+'">परामर्श लें</button></article>');
  var o=document.createElement("option");o.value=s[1];o.textContent=s[1];select.append(o);
});

document.getElementById("year").textContent=new Date().getFullYear();
var nav=document.getElementById("nav"), hamb=document.getElementById("hamb");
function closeNav(){nav.classList.remove("open");hamb.setAttribute("aria-expanded","false")}
hamb.onclick=function(){var open=nav.classList.toggle("open");hamb.setAttribute("aria-expanded",String(open))};
nav.querySelectorAll("a").forEach(function(a){a.onclick=closeNav});

var modal=document.getElementById("modal"), mt=document.getElementById("mt"), md=document.getElementById("md"), ml=document.getElementById("ml");
function openService(i){var s=services[i];currentService=s[1];mt.textContent=s[1];md.textContent=s[3];ml.innerHTML=s[4].map(function(x){return "<li>"+x+"</li>"}).join("");modal.classList.add("show")}
document.addEventListener("click",function(e){
  var d=e.target.closest(".detail"), b=e.target.closest(".book");
  if(d)openService(+d.dataset.i);
  if(b){select.value=b.dataset.name;modal.classList.remove("show");document.getElementById("booking").scrollIntoView({behavior:"smooth"})}
});
document.getElementById("close").onclick=function(){modal.classList.remove("show")};
modal.onclick=function(e){if(e.target===modal)modal.classList.remove("show")};
document.getElementById("mb").onclick=function(){select.value=currentService;modal.classList.remove("show");document.getElementById("booking").scrollIntoView({behavior:"smooth"})};

var today=new Date();today.setMinutes(today.getMinutes()-today.getTimezoneOffset());
document.querySelector('input[name="birthDate"]').max=today.toISOString().split("T")[0];

function showToast(t){var x=document.getElementById("toast");x.textContent=t;x.classList.add("show");setTimeout(function(){x.classList.remove("show")},2400)}

var bookingForm=document.getElementById("form"), payButton=document.getElementById("payNowButton"), upiBox=document.getElementById("upiBox"), utrForm=document.getElementById("utrForm"), receiptBox=document.getElementById("receiptBox"), bookingStatus=document.getElementById("bookingStatus");
function setStatus(title,msg,isErr){
  document.getElementById("bookingStatusTitle").textContent=title;
  document.getElementById("bookingStatusText").textContent=msg;
  bookingStatus.classList.toggle("error",Boolean(isErr));
  bookingStatus.hidden=false;
}
function esc(v){return String(v==null?"":v).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]})}

bookingForm.onsubmit=async function(e){
  e.preventDefault();
  if(!bookingForm.reportValidity())return;
  payButton.disabled=true;
  receiptBox.hidden=true;
  setStatus("₹"+ADVANCE_INR+" एडवांस पेमेंट QR तैयार हो रहा है…","कृपया प्रतीक्षा करें।",false);
  var formData=Object.fromEntries(new FormData(bookingForm).entries());
  formData.whatsappConsent=formData.whatsappConsent==="on";
  try{
    var res=await fetch("/api/bookings/create",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(formData)});
    var data=await res.json().catch(function(){return {}});
    if(!res.ok)throw new Error(data.error||"बुकिंग शुरू नहीं हो सकी।");
    activeBookingId=data.bookingId;
    document.getElementById("upiServiceLabel").textContent=data.service;
    document.getElementById("upiBookingNum").textContent=data.number;
    document.getElementById("upiAmtLabel").textContent="₹"+data.amountInr;
    document.getElementById("upiIdText").textContent=data.upiId;
    document.getElementById("upiNumText").textContent=data.upiNumber;
    document.getElementById("upiPayeeText").textContent=data.payeeName;
    document.getElementById("upiDeepLink").href=data.upiUri;
    document.getElementById("upiQrImg").src="https://api.qrserver.com/v1/create-qr-code/?size=250x250&data="+encodeURIComponent(data.upiUri);
    upiBox.hidden=false;
    bookingStatus.hidden=true;
    document.getElementById("utrInput").value="";
    document.getElementById("utrSubmitBtn").disabled=false;
    upiBox.scrollIntoView({behavior:"smooth",block:"nearest"});
  }catch(err){
    payButton.disabled=false;
    setStatus("त्रुटि हुई।",err.message,true);
  }
};

function copyText(txt,msg){
  if(navigator.clipboard&&navigator.clipboard.writeText){
    navigator.clipboard.writeText(txt).then(function(){showToast(msg)}).catch(function(){showToast(txt)});
  }else{showToast(txt)}
}
document.getElementById("copyUpiId").onclick=function(){copyText(document.getElementById("upiIdText").textContent,"UPI ID कॉपी हो गई!")};
document.getElementById("copyUpiNum").onclick=function(){copyText(document.getElementById("upiNumText").textContent,"UPI नंबर कॉपी हो गया!")};

utrForm.onsubmit=async function(e){
  e.preventDefault();
  var utr=document.getElementById("utrInput").value.trim();
  if(!activeBookingId||utr.length<8){setStatus("त्रुटि","कृपया सही UTR / Transaction नंबर लिखें।",true);return}
  var btn=document.getElementById("utrSubmitBtn");btn.disabled=true;
  try{
    var res=await fetch("/api/bookings/utr",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({bookingId:activeBookingId,utr:utr})});
    var data=await res.json().catch(function(){return {}});
    if(!res.ok)throw new Error(data.error||"पेमेंट कन्फर्म नहीं हो सका।");
    upiBox.hidden=true;
    bookingStatus.hidden=true;
    bookingForm.hidden=true;
    var b=data.booking;
    document.getElementById("receiptDetails").innerHTML=
      '<div><b>बुकिंग संख्या</b>'+esc(b.number)+'</div>'+
      '<div><b>स्थिति</b><span style="color:#0e6b38;font-weight:900">Accepted ✓ (स्वीकृत)</span></div>'+
      '<div><b>नाम</b>'+esc(b.name)+'</div>'+
      '<div><b>मोबाइल</b>'+esc(b.phone)+'</div>'+
      '<div><b>सेवा</b>'+esc(b.service)+'</div>'+
      '<div><b>एडवांस पेमेंट</b>₹'+esc(data.amountInr)+' (Paid ✓)</div>'+
      '<div><b>UTR / Ref No.</b>'+esc(b.utr)+'</div>'+
      '<div><b>जन्म विवरण</b>'+esc(b.birthDate||"-")+' '+esc(b.birthTime||"")+' '+esc(b.birthPlace||"")+'</div>'+
      '<div style="grid-column:1/-1"><b>पूरा पता</b>'+esc(b.address)+'</div>';
    var waMsg=encodeURIComponent("🙏 नमस्ते आचार्य जी, मैंने Raghav Jyotish Sansthan में अपनी बुकिंग कन्फर्म की है:\\nबुकिंग नं: "+b.number+"\\nनाम: "+b.name+"\\nसेवा: "+b.service+"\\nएडवांस पेमेंट: ₹"+data.amountInr+"\\nUTR नं: "+b.utr);
    document.getElementById("receiptWaBtn").href="https://wa.me/917607577210?text="+waMsg;
    receiptBox.hidden=false;
    receiptBox.scrollIntoView({behavior:"smooth",block:"nearest"});
  }catch(err){
    btn.disabled=false;
    setStatus("कन्फर्म नहीं हो सका।",err.message,true);
  }
};

document.getElementById("newBookingBtn").onclick=function(){
  bookingForm.reset();
  bookingForm.hidden=false;
  receiptBox.hidden=true;
  payButton.disabled=false;
  activeBookingId="";
};

/* OWNER-ONLY ADMIN PANEL */
var adminModal=document.getElementById("adminModal"), adminLoginView=document.getElementById("adminLoginView"), adminDashView=document.getElementById("adminDashView"), adminLoginForm=document.getElementById("adminLoginForm"), adminLoginErr=document.getElementById("adminLoginErr"), adminList=document.getElementById("adminList"), adminStats=document.getElementById("adminStats"), adminSearch=document.getElementById("adminSearch");
var adminToken=sessionStorage.getItem("rjsAdminToken")||"", adminBookings=[], adminFilter="all";
function openAdminModal(){adminModal.classList.add("show");if(adminToken){loadAdminBookings()}else{adminLoginView.hidden=false;adminDashView.hidden=true}}
function closeAdminModal(){adminModal.classList.remove("show")}
document.getElementById("adminSecretBtn").onclick=openAdminModal;
document.getElementById("adminClose").onclick=closeAdminModal;
adminModal.onclick=function(e){if(e.target===adminModal)closeAdminModal()};
if(location.hash==="#admin")openAdminModal();

adminLoginForm.onsubmit=async function(e){
  e.preventDefault();adminLoginErr.hidden=true;
  var password=document.getElementById("adminPassInput").value;
  try{
    var res=await fetch("/api/admin/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({password:password})});
    var data=await res.json().catch(function(){return {}});
    if(!res.ok)throw new Error(data.error||"गलत पासवर्ड।");
    adminToken=data.token;sessionStorage.setItem("rjsAdminToken",adminToken);
    document.getElementById("adminPassInput").value="";
    loadAdminBookings();
  }catch(err){document.getElementById("adminLoginErrText").textContent=err.message;adminLoginErr.hidden=false}
};

async function loadAdminBookings(){
  adminLoginView.hidden=true;adminDashView.hidden=false;adminList.innerHTML="<p>लोड हो रहा है…</p>";
  try{
    var res=await fetch("/api/admin/bookings",{headers:{Authorization:"Bearer "+adminToken},cache:"no-store"});
    if(res.status===401){adminToken="";sessionStorage.removeItem("rjsAdminToken");adminLoginView.hidden=false;adminDashView.hidden=true;return}
    var data=await res.json();
    adminBookings=data.bookings||[];
    var s=data.stats||{};
    var dbBadge=document.getElementById("adminDbBadge");
    if(dbBadge){dbBadge.innerHTML=data.storage==="cloud"?'<span style="color:#0e6b38">● Cloud Database Connected (Permanent Save ✓)</span>':'<span style="color:#915800">● Local File Mode (bookings.json)</span>'}
    adminStats.innerHTML='<div class="stat-box"><small>कुल बुकिंग</small><b>'+esc(s.total||0)+'</b></div><div class="stat-box"><small>स्वीकृत (Accepted & Paid)</small><b>'+esc(s.acceptedPaid||0)+'</b></div><div class="stat-box"><small>पेमेंट बाकी</small><b>'+esc(s.pendingPayment||0)+'</b></div><div class="stat-box"><small>कुल एडवांस राशि</small><b>₹'+esc(s.revenueInr||0)+'</b></div>';
    renderAdminBookings();
  }catch(err){adminList.innerHTML='<p style="color:#9c1c1c">'+esc(err.message)+'</p>'}
}

function renderAdminBookings(){
  var q=adminSearch.value.trim().toLowerCase();
  var list=adminBookings.filter(function(b){
    if(adminFilter==="confirmed"&&b.status!=="confirmed")return false;
    if(adminFilter==="pending_payment"&&b.status!=="pending_payment")return false;
    if(adminFilter==="completed"&&b.adminStatus!=="completed")return false;
    if(!q)return true;
    return [b.number,b.name,b.phone,b.service,b.utr,b.address,b.birthPlace].some(function(x){return String(x||"").toLowerCase().indexOf(q)!==-1});
  });
  if(!list.length){adminList.innerHTML="<p>कोई बुकिंग नहीं मिली।</p>";return}
  adminList.innerHTML=list.map(function(b){
    var payBadge=b.status==="confirmed"?'<span class="badge paid">₹'+esc(Math.round((b.amount||0)/100))+' Paid ✓</span>':'<span class="badge pending">Payment Pending</span>';
    var admLabel=b.adminStatus==="accepted"?"Accepted ✓":b.adminStatus==="completed"?"Completed":b.adminStatus==="cancelled"?"Cancelled":"Pending";
    var admBadge='<span class="badge '+esc(b.adminStatus||"pending")+'">'+admLabel+'</span>';
    var waText=encodeURIComponent("नमस्ते "+b.name+" जी, Raghav Jyotish Sansthan में आपकी "+b.service+" बुकिंग ("+b.number+") स्वीकार है।");
    var idAttr=esc(b.bookingId);
    return '<div class="b-card"><div class="b-head"><div><strong>'+esc(b.number)+' — '+esc(b.name)+'</strong> <small>('+esc(b.phone)+')</small><div style="font-size:13px;color:#65170c;font-weight:800">'+esc(b.service)+' • एडवांस: ₹'+esc(Math.round((b.amount||0)/100))+(b.utr?' • UTR: '+esc(b.utr):"")+'</div></div><div class="badges">'+payBadge+admBadge+'</div></div><div class="b-meta"><div><b>पता:</b> '+esc(b.address)+'</div><div><b>जन्म तिथि/समय:</b> '+esc(b.birthDate||"-")+' '+esc(b.birthTime||"")+'</div><div><b>जन्म स्थान:</b> '+esc(b.birthPlace||"-")+'</div></div><div class="b-actions">'+(b.adminStatus!=="accepted"||b.status!=="confirmed"?'<button class="b-btn b-accept" type="button" data-act="accept_paid" data-id="'+idAttr+'">✓ Accept & Confirm Paid</button>':"")+(b.adminStatus!=="completed"?'<button class="b-btn b-complete" type="button" data-act="completed" data-id="'+idAttr+'">पूर्ण (Complete)</button>':"")+'<a class="b-btn b-wa" href="https://wa.me/91'+esc(b.phone)+'?text='+waText+'" target="_blank" rel="noopener noreferrer">WhatsApp भेजें</a>'+(b.adminStatus!=="cancelled"?'<button class="b-btn b-cancel" type="button" data-act="cancelled" data-id="'+idAttr+'">रद्द करें</button>':"")+'<button class="b-btn b-del" type="button" data-act="delete" data-id="'+idAttr+'">हटाएँ</button></div></div>';
  }).join("");
}

adminList.addEventListener("click",async function(e){
  var btn=e.target.closest("[data-act]");if(!btn)return;
  var id=btn.getAttribute("data-id"), act=btn.getAttribute("data-act");
  if(act==="delete"){
    if(!confirm("क्या आप यह बुकिंग हटाना चाहते हैं?"))return;
    var r=await fetch("/api/admin/bookings/"+encodeURIComponent(id),{method:"DELETE",headers:{Authorization:"Bearer "+adminToken}});
    if(r.ok){showToast("बुकिंग हटाई गई।");loadAdminBookings()}else{showToast("हटाया नहीं जा सका।")}
    return;
  }
  var payload=act==="accept_paid"?{adminStatus:"accepted",status:"confirmed"}:{adminStatus:act};
  var r2=await fetch("/api/admin/bookings/"+encodeURIComponent(id),{method:"PATCH",headers:{"Content-Type":"application/json",Authorization:"Bearer "+adminToken},body:JSON.stringify(payload)});
  if(r2.ok){showToast(act==="accept_paid"?"बुकिंग Accept और Paid कन्फर्म हो गई!":"स्थिति अपडेट हुई।");loadAdminBookings()}else{showToast("अपडेट नहीं हो सका।")}
});

document.querySelectorAll(".filter-btn").forEach(function(btn){btn.onclick=function(){document.querySelectorAll(".filter-btn").forEach(function(b){b.classList.remove("active")});btn.classList.add("active");adminFilter=btn.dataset.filter;renderAdminBookings()}});
adminSearch.oninput=renderAdminBookings;
document.getElementById("adminRefreshBtn").onclick=loadAdminBookings;
document.getElementById("adminLogoutBtn").onclick=function(){adminToken="";sessionStorage.removeItem("rjsAdminToken");adminLoginView.hidden=false;adminDashView.hidden=true};
document.addEventListener("keydown",function(e){
  if(e.ctrlKey&&e.shiftKey&&e.key.toLowerCase()==="a"){e.preventDefault();openAdminModal()}
  if(e.key==="Escape"){modal.classList.remove("show");closeNav();closeAdminModal()}
});
</script>
</body>
</html>`;

// ==================== HTTP SERVER & API ROUTES ====================
const loginAttempts = new Map();
async function handleRequest(req, res) {
  try {
    const pathname = new URL(req.url, "http://" + (req.headers.host || "localhost")).pathname;

    if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) return sendHtml(res, 200, INDEX_HTML);

    // यदि फोल्डर में अलग से फाइल मौजूद हो तो पहले उसे सर्व करेगा, वरना नीचे दी गई आपकी फाइल दिखाएगा
    if (req.method === "GET" && tryServeStatic(pathname, res)) return;

    if (req.method === "GET" && pathname === "/privacy.html") return sendHtml(res, 200, PRIVACY_HTML);
    if (req.method === "GET" && pathname === "/terms.html") return sendHtml(res, 200, TERMS_HTML);
    if (req.method === "GET" && pathname === "/refund.html") return sendHtml(res, 200, REFUND_HTML);

    // 1) Create Booking & Return ₹1100 Advance UPI QR Details
    if (req.method === "POST" && pathname === "/api/bookings/create") {
      const b = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      if (!b.name || !/^[0-9]{10}$/.test(String(b.phone || "")) || !b.service || !b.address || !b.whatsappConsent) {
        return sendJson(res, 400, { error: "कृपया नाम, 10 अंकों का मोबाइल नंबर, सेवा और पूरा पता सही भरें।" });
      }
      const amountInr = ADVANCE_BOOKING_INR;
      const bookingId = crypto.randomUUID();
      const number = "RJS-" + Math.floor(100000 + Math.random() * 900000);
      await dbSaveBooking({
        bookingId, number, amount: amountInr * 100, currency: "INR",
        name: String(b.name).trim(), phone: String(b.phone).trim(), service: String(b.service).trim(),
        address: String(b.address).trim(), birthDate: b.birthDate || "", birthTime: b.birthTime || "",
        birthPlace: b.birthPlace || "", utr: "", status: "pending_payment", adminStatus: "pending",
        createdAt: new Date().toISOString()
      });
      const upiUri = "upi://pay?pa=" + encodeURIComponent(UPI_ID) + "&pn=" + encodeURIComponent(PAYEE_NAME) + "&am=" + amountInr + "&cu=INR&tn=" + encodeURIComponent(number + " Advance " + b.service);
      return sendJson(res, 200, { bookingId, number, service: b.service, amountInr, upiId: UPI_ID, upiNumber: UPI_NUMBER, payeeName: PAYEE_NAME, upiUri });
    }

    // 2) Submit UTR Number -> Automatically Confirm Payment & Accept Booking
    if (req.method === "POST" && pathname === "/api/bookings/utr") {
      const b = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const utr = String(b.utr || "").trim();
      if (!b.bookingId || !/^[A-Za-z0-9\-_]{8,30}$/.test(utr)) {
        return sendJson(res, 400, { error: "कृपया सही UTR / Transaction नंबर लिखें (कम से कम 8 अक्षर/अंक)।" });
      }
      const list = await dbListBookings();
      const existing = list.find(x => x.bookingId === b.bookingId);
      if (!existing) return sendJson(res, 404, { error: "बुकिंग नहीं मिली।" });

      const duplicate = list.find(x => x.bookingId !== b.bookingId && x.utr && x.utr.toLowerCase() === utr.toLowerCase());
      if (duplicate) {
        return sendJson(res, 400, { error: "यह UTR नंबर पहले ही किसी अन्य बुकिंग में उपयोग हो चुका है।" });
      }

      const nowIso = new Date().toISOString();
      existing.utr = utr;
      existing.status = "confirmed";
      existing.adminStatus = "accepted";
      existing.utrSubmittedAt = nowIso;
      existing.acceptedAt = nowIso;
      await dbSaveBooking(existing);
      return sendJson(res, 200, {
        ok: true,
        number: existing.number,
        amountInr: Math.round((existing.amount || ADVANCE_BOOKING_INR * 100) / 100),
        status: "confirmed",
        adminStatus: "accepted",
        booking: existing
      });
    }

    // 3) Admin Login
    if (req.method === "POST" && pathname === "/api/admin/login") {
      const ip = req.socket.remoteAddress || "unknown";
      const rec = loginAttempts.get(ip) || { count: 0, resetAt: Date.now() + 15 * 60 * 1000 };
      if (Date.now() > rec.resetAt) { rec.count = 0; rec.resetAt = Date.now() + 15 * 60 * 1000; }
      if (rec.count >= 5) return sendJson(res, 429, { error: "बहुत अधिक गलत प्रयास। 15 मिनट बाद प्रयास करें।" });
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      if (!safeEqual(body.password, ADMIN_PASSWORD)) {
        rec.count += 1; loginAttempts.set(ip, rec);
        return sendJson(res, 401, { error: "गलत एडमिन पासवर्ड।" });
      }
      loginAttempts.delete(ip);
      return sendJson(res, 200, { token: signToken({ role: "admin", exp: Date.now() + 12 * 60 * 60 * 1000 }) });
    }

    // 4) Admin Bookings APIs
    if (pathname.startsWith("/api/admin/bookings")) {
      const auth = req.headers.authorization || "";
      if (!verifyToken(auth.startsWith("Bearer ") ? auth.slice(7) : "")) return sendJson(res, 401, { error: "Unauthorized" });
      if (req.method === "GET" && pathname === "/api/admin/bookings") {
        const list = await dbListBookings();
        const confirmed = list.filter(b => b.status === "confirmed");
        return sendJson(res, 200, {
          storage: USE_CLOUD_DB ? "cloud" : "local",
          bookings: list,
          stats: {
            total: list.length,
            acceptedPaid: list.filter(b => b.status === "confirmed" && b.adminStatus === "accepted").length,
            pendingPayment: list.filter(b => b.status === "pending_payment").length,
            revenueInr: Math.round(confirmed.reduce((s, b) => s + (b.amount || 0), 0) / 100)
          }
        });
      }
      const id = decodeURIComponent(pathname.slice("/api/admin/bookings/".length));
      if (req.method === "PATCH" && id) {
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        const existing = await dbGetBooking(id);
        if (!existing) return sendJson(res, 404, { error: "Not found" });
        if (["pending", "accepted", "completed", "cancelled"].includes(body.adminStatus)) existing.adminStatus = body.adminStatus;
        if (["pending_payment", "confirmed"].includes(body.status)) existing.status = body.status;
        existing.updatedAt = new Date().toISOString();
        await dbSaveBooking(existing);
        return sendJson(res, 200, { ok: true, booking: existing });
      }
      if (req.method === "DELETE" && id) {
        const ok = await dbDeleteBooking(id);
        if (!ok) return sendJson(res, 404, { error: "Not found" });
        return sendJson(res, 200, { ok: true });
      }
    }

    if (req.method === "GET" && pathname === "/robots.txt") {
      const base = "https://" + (req.headers.host || "raghav-jyotish-sansthan.onrender.com");
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("User-agent: *\nAllow: /\nSitemap: " + base + "/sitemap.xml\n");
    }
    if (req.method === "GET" && pathname === "/sitemap.xml") {
      const base = "https://" + (req.headers.host || "raghav-jyotish-sansthan.onrender.com");
      res.writeHead(200, { "Content-Type": "application/xml; charset=utf-8" });
      return res.end('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' + base + '/</loc><priority>1.0</priority></url><url><loc>' + base + '/privacy.html</loc></url><url><loc>' + base + '/terms.html</loc></url><url><loc>' + base + '/refund.html</loc></url></urlset>');
    }
    if (req.method === "GET" && pathname === "/favicon.svg") {
      res.writeHead(200, { "Content-Type": "image/svg+xml" });
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" fill="#65170c" stroke="#d69b35" stroke-width="4"/><text x="32" y="42" font-size="32" text-anchor="middle" fill="#ffd67f">ॐ</text></svg>');
    }
    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    sendJson(res, 500, { error: err.message || "Server error" });
  }
}

function listAllImagesInProject() {
  const found = [];
  for (const dirRel of IMAGE_DIRS) {
    const dirAbs = path.resolve(__dirname, dirRel);
    if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) continue;
    try {
      for (const f of fs.readdirSync(dirAbs)) {
        if (/\.(jpe?g|png|webp|gif|svg)$/i.test(f)) {
          found.push(path.relative(__dirname, path.join(dirAbs, f)));
        }
      }
    } catch {}
  }
  return [...new Set(found)];
}

module.exports = handleRequest;

if (require.main === module) {
  const server = http.createServer(handleRequest);
  server.listen(PORT, () => {
  console.log("Raghav Jyotish Sansthan running on http://localhost:" + PORT);
  console.log("Project folder:", __dirname);
  console.log("Database:", USE_CLOUD_DB ? "Cloud (Upstash Redis — Permanent)" : "Local (bookings.json)");
  let missingCount = 0;
  for (const route of Object.keys(IMAGE_CANDIDATES)) {
    const found = resolveAliasedImage(route);
    if (found) {
      console.log("  [OK] " + route + " -> " + path.relative(__dirname, found));
    } else {
      missingCount++;
      console.log("  [MISSING] " + route + " (save photo as " + path.basename(route) + " or 1/2/3 in public/images/ or project folder)");
    }
  }
  if (missingCount > 0) {
    const imgs = listAllImagesInProject();
    console.log("  Images currently found in your folders:", imgs.length ? imgs.join(", ") : "NONE (0 image files found!)");
  }
});
}
