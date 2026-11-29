// '3urfti — the backend server.
//
// It does two jobs:
//   1. Sends the website files (index.html, dashboard.html, css/, js/) to visitors' browsers.
//   2. Answers the website's questions at /api/... — sign up, log in, profiles, requests and chats —
//      and saves everything in the database (server/db.js), so it's the same on every device.
//
// 🔒 The gender rule lives here too: a student only ever receives profiles of their own gender,
// and the server refuses requests or messages between different genders.
//
// It only uses tools built into Node.js, so on your own computer it runs with no installing:
//   node server/server.js      then open http://localhost:8080

const http = require("http");
const path = require("path");
const fs = require("fs");
const vm = require("vm");
const crypto = require("crypto");
const db = require("./db");

const ROOT = path.join(__dirname, "..");
const PORT = process.env.PORT || 8080;
const ON_CLOUD = Boolean(process.env.K_SERVICE); // Cloud Run sets K_SERVICE for us

// The secret used to sign login cookies so nobody can fake one. On Cloud Run it comes from deploy.ps1.
const SECRET = process.env.SESSION_SECRET || (ON_CLOUD ? null : "local-dev-secret-not-for-real-use");
if (!SECRET) throw new Error("SESSION_SECRET is missing. Deploy with deploy.ps1, which sets it for you.");

// The 24 sample students come from the same file the website uses, js/data.js
const SAMPLES = vm.runInNewContext(fs.readFileSync(path.join(ROOT, "js", "data.js"), "utf8") + ";SAMPLE_PROFILES", {});
const sampleById = (id) => SAMPLES.find((p) => p.id === id) || null;

const BG_MAX = 950_000;    // a Firestore document can hold about 1 MB
const PHOTO_MAX = 400_000;

/* ---------- Passwords: scrypt, a slow scramble that's hard to crack ---------- */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  return `scrypt:${salt}:${crypto.scryptSync(password, salt, 64).toString("hex")}`;
}
function checkPassword(password, stored) {
  const [, salt, hash] = String(stored).split(":");
  if (!salt || !hash) return false;
  return crypto.timingSafeEqual(crypto.scryptSync(password, salt, 64), Buffer.from(hash, "hex"));
}

/* ---------- Login cookie: "userId.signature", readable only by the server ---------- */
const COOKIE = "sid";
const sign = (value) => crypto.createHmac("sha256", SECRET).update(value).digest("base64url");

function sessionCookie(userId) {
  const value = userId ? `${userId}.${sign(userId)}` : "";
  const maxAge = userId ? 30 * 24 * 3600 : 0; // 30 days, or 0 = delete it
  return `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${ON_CLOUD ? "; Secure" : ""}`;
}
function sessionUserId(req) {
  const raw = (req.headers.cookie || "").split(/;\s*/).find((c) => c.startsWith(COOKIE + "="));
  if (!raw) return null;
  const value = decodeURIComponent(raw.slice(COOKIE.length + 1));
  const dot = value.lastIndexOf(".");
  const id = value.slice(0, dot);
  const sig = Buffer.from(value.slice(dot + 1));
  const expected = Buffer.from(sign(id));
  return dot > 0 && sig.length === expected.length && crypto.timingSafeEqual(sig, expected) ? id : null;
}

/* ---------- Profiles ---------- */
// A real account lives in the "users" collection. A sample student only gets a document there
// once someone logs in as them (Demo buttons) and changes something.
async function getProfile(id) {
  return (await db.get("users", id)) || sampleById(id);
}
async function updateProfile(id, changes) {
  if (await db.get("users", id)) return db.update("users", id, changes);
  const sample = sampleById(id);
  if (!sample) throw new HttpError(404, "not_found");
  await db.set("users", id, { ...sample, sample: true, ...changes });
}
// What other students may see: never the email, password or account flags
function publicProfile({ email, passwordHash, premium, seeded, sample, createdAt, ...rest }) {
  return rest;
}

// Someone the logged-in student is allowed to deal with: exists, same gender, not themselves
async function sameGenderOther(me, otherId) {
  if (typeof otherId !== "string" || otherId === me.id) return null;
  const other = await getProfile(otherId);
  return other && other.gender === me.gender ? other : null;
}

/* ---------- Checking what the browser sends ---------- */
const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const pair = (v, max = 100) => (v && typeof v === "object" ? { en: text(v.en, max), ar: text(v.ar, max) } : null);
const oneOf = (v, list) => (list.includes(v) ? v : null);
const isImage = (v, max) => typeof v === "string" && v.startsWith("data:image/") && v.length <= max;
const YEARS = ["y1", "y2", "y3", "y4", "y5", "grad"];
const GOALS = ["roommate", "friends", "both"];

function budget(v) {
  if (!v || typeof v !== "object") return null;
  const num = (n) => (n == null || n === "" ? null : Math.max(0, Math.round(Number(n)) || 0));
  const min = num(v.min);
  const max = num(v.max);
  if (min == null && max == null) return null;
  return { min, max, currency: text(v.currency, 3).toUpperCase() || "KWD" };
}
function look(v) {
  const out = {};
  if (v && typeof v === "object") for (const key of ["icon", "color", "background"]) if (key in v) out[key] = text(v[key], 40);
  return out;
}

// Names of colleges and majors students typed themselves, to suggest at sign-up.
// Kept for 5 minutes so we don't read every account on every visit (Firestore counts each read).
let typedCache = { at: 0, names: null };
async function typedNames() {
  if (typedCache.names && Date.now() - typedCache.at < 5 * 60_000) return typedCache.names;
  const everyone = await db.all("users");
  const names = {
    colleges: everyone.filter((u) => u.university === "other" && u.customUni).map((u) => u.customUni),
    majors: everyone.map((u) => u.major?.en).filter(Boolean),
  };
  typedCache = { at: Date.now(), names };
  return names;
}

class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; }
}

/* ---------- The API: one function per address ---------- */
// Each one gets { req, body, me } and returns the answer to send back as JSON.
// `login: true` means only a logged-in student may use it; `limit` is a speed limit [times, minutes].
const routes = {
  // Everything the page needs when it opens
  "GET /api/state": {
    async handler({ req }) {
      const id = sessionUserId(req);
      const me = id && (await getProfile(id));

      const typed = await typedNames();
      if (!me) return { meId: null, users: [], connections: [], messages: [], typed };

      // 🔒 Only students of the same gender ever leave the server
      const users = (await db.where("users", "gender", me.gender)).map(publicProfile);
      const connections = [...(await db.where("connections", "from", me.id)), ...(await db.where("connections", "to", me.id))];
      const messages = [...(await db.where("messages", "from", me.id)), ...(await db.where("messages", "to", me.id))]
        .sort((a, b) => a.at - b.at);
      const background = await db.get("backgrounds", me.id);

      return {
        meId: me.id, users, connections, messages, typed,
        premium: Boolean(me.premium), seeded: Boolean(me.seeded), bgImage: background?.dataUrl || null,
      };
    },
  },

  "POST /api/auth/register": {
    limit: [10, 10],
    async handler({ body: b, setCookie }) {
      const email = text(b.email, 200).toLowerCase();
      const gender = oneOf(b.gender, ["female", "male"]);
      const fullName = text(b.fullName, 80);
      if (!fullName || !/^\S+@\S+\.\S+$/.test(email) || typeof b.password !== "string" || b.password.length < 6 || !gender) {
        throw new HttpError(400, "invalid");
      }
      if ((await db.where("users", "email", email)).length) throw new HttpError(409, "exists");

      const user = {
        id: "u-" + crypto.randomUUID().slice(0, 13),
        email,
        passwordHash: hashPassword(b.password.slice(0, 200)),
        name: { en: fullName, ar: fullName },
        gender, // 🔒 set once; nothing lets a student change it later
        year: oneOf(b.year, YEARS) || "y1",
        university: text(b.university, 60) || "other",
        customUni: text(b.customUni, 100),
        lookingFor: oneOf(b.lookingFor, GOALS) || "both",
        interests: Array.isArray(b.interests) ? b.interests.slice(0, 30).map((i) => text(i, 40)).filter(Boolean) : [],
        major: pair(b.major) || { en: "", ar: "" },
        from: pair(b.from),
        budget: budget(b.budget),
        bio: { en: "", ar: "" },
        createdAt: Date.now(),
      };
      await db.set("users", user.id, user);
      setCookie(sessionCookie(user.id));
      return { me: publicProfile(user) };
    },
  },

  "POST /api/auth/login": {
    limit: [20, 10],
    async handler({ body, setCookie }) {
      const [user] = await db.where("users", "email", text(body.email, 200).toLowerCase());
      if (!user || !checkPassword(String(body.password || ""), user.passwordHash)) throw new HttpError(401, "login");
      setCookie(sessionCookie(user.id));
      return { me: publicProfile(user) };
    },
  },

  // The "Demo (female)" / "Demo (male)" buttons: log in as one of the sample students
  "POST /api/auth/demo": {
    async handler({ body, setCookie }) {
      if (!sampleById(body.id)) throw new HttpError(400, "invalid");
      setCookie(sessionCookie(body.id));
      return { ok: true };
    },
  },

  "POST /api/auth/logout": {
    async handler({ setCookie }) {
      setCookie(sessionCookie(null));
      return { ok: true };
    },
  },

  // My own profile: look, photo, where I'm from, budget. gender, name and email are never accepted here.
  "PATCH /api/me": {
    login: true,
    async handler({ body: b, me }) {
      const changes = {};
      if ("look" in b) changes.look = { ...me.look, ...look(b.look) };
      if ("photo" in b) {
        if (b.photo !== null && !isImage(b.photo, PHOTO_MAX)) throw new HttpError(413, "photo");
        changes.photo = b.photo;
      }
      if ("from" in b) changes.from = pair(b.from);
      if ("budget" in b) changes.budget = budget(b.budget);
      if (b.seeded === true) changes.seeded = true;
      if (b.premium === true) changes.premium = true; // demo only: a real app would ask the payment company first
      await updateProfile(me.id, changes);
      return { ok: true };
    },
  },

  "PUT /api/me/background": {
    login: true,
    async handler({ body, me }) {
      if (!isImage(body.dataUrl, BG_MAX)) throw new HttpError(413, "photo");
      await db.set("backgrounds", me.id, { dataUrl: body.dataUrl });
      return { ok: true };
    },
  },

  // Connection requests: { from, to, status: "pending" | "accepted" | null }. You must be one of the two.
  "POST /api/connections": {
    login: true,
    async handler({ body, me }) {
      const { from, to } = body;
      const status = body.status ?? null;
      if (![null, "pending", "accepted"].includes(status) || (from !== me.id && to !== me.id)) throw new HttpError(400, "invalid");
      if (!(await sameGenderOther(me, from === me.id ? to : from))) throw new HttpError(404, "not_found"); // 🔒

      const id = `${from}__${to}`;
      if (status) await db.set("connections", id, { from, to, status });
      else await db.remove("connections", id);
      return { ok: true };
    },
  },

  // Chat messages. You send your own; only the pretend sample students may "send" to you (their demo replies).
  "POST /api/messages": {
    login: true,
    limit: [60, 1],
    async handler({ body, me }) {
      const { from, to } = body;
      const message = text(body.text, 2000);
      if (!message || (from !== me.id && to !== me.id)) throw new HttpError(400, "invalid");
      if (from !== me.id && !sampleById(from)) throw new HttpError(403, "forbidden");
      if (!(await sameGenderOther(me, from === me.id ? to : from))) throw new HttpError(404, "not_found"); // 🔒
      await db.set("messages", crypto.randomUUID(), { from, to, text: message, at: Date.now() });
      return { ok: true };
    },
  },
};

/* ---------- A tiny speed limit, so nobody can guess passwords thousands of times ---------- */
const hits = new Map();
function tooFast(key, [max, minutes]) {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((t) => now - t < minutes * 60_000);
  hits.set(key, [...recent, now]);
  return recent.length >= max;
}
// Google's front door adds the visitor's real address to the end of this header
const visitorIp = (req) => (req.headers["x-forwarded-for"] || "").split(",").pop().trim() || req.socket.remoteAddress;

/* ---------- Reading the JSON the browser sent ---------- */
function readJson(req, limit = 2_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new HttpError(413, "too_big")); req.destroy(); } else chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolve(body && typeof body === "object" ? body : {});
      } catch { reject(new HttpError(400, "bad_json")); }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data, cookie) {
  const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  if (cookie) headers["Set-Cookie"] = cookie;
  res.writeHead(status, headers);
  res.end(JSON.stringify(data));
}

async function handleApi(req, res, pathname) {
  const route = routes[`${req.method} ${pathname}`];
  if (!route) return sendJson(res, 404, { error: "not_found" });
  let cookie;
  try {
    if (route.limit && tooFast(visitorIp(req) + pathname, route.limit)) throw new HttpError(429, "too_many");
    const body = req.method === "GET" ? {} : await readJson(req);
    let me = null;
    if (route.login) {
      const id = sessionUserId(req);
      me = id && (await getProfile(id));
      if (!me) throw new HttpError(401, "login");
    }
    const data = await route.handler({ req, body, me, setCookie: (c) => { cookie = c; } });
    sendJson(res, 200, data, cookie);
  } catch (err) {
    if (!(err instanceof HttpError)) console.error(err);
    sendJson(res, err.status || 500, { error: err instanceof HttpError ? err.message : "server" });
  }
}

/* ---------- The website files ---------- */
// Only these pages and the css/ and js/ folders are sent out — never the server code or the database file
const PAGES = { "/": "index.html", "/index.html": "index.html", "/dashboard": "dashboard.html", "/dashboard.html": "dashboard.html" };
const TYPES = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".ico": "image/x-icon",
};

function serveFile(res, pathname) {
  const file = PAGES[pathname] || (/^\/(css|js)\/[\w.-]+$/.test(pathname) && pathname.slice(1));
  if (!file) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Page not found");
  }
  fs.readFile(path.join(ROOT, file), (err, content) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Page not found");
    }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(content);
  });
}

http.createServer((req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  if (pathname.startsWith("/api/")) handleApi(req, res, pathname);
  else if (req.method === "GET" || req.method === "HEAD") serveFile(res, pathname);
  else sendJson(res, 405, { error: "method" });
}).listen(PORT, () => {
  console.log(`'3urfti is running on http://localhost:${PORT}  (database: ${db.kind})`);
});
