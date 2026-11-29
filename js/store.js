// '3urfti — the website's link to the backend server (server/server.js).
//
// When a page opens, Store asks the server for everything it needs (GET /api/state) and keeps a copy
// in memory. Reading is instant from that copy. Every change updates the copy straight away AND is
// sent to the server, which saves it in the database — so your account works on any device.
//
// Pages load their own scripts with Store.start([...]) so they only run once that first answer has arrived.

const Store = (() => {
  let state = { meId: null, users: [], connections: [], messages: [], typed: { colleges: [], majors: [] } };

  const PHOTO_MAX = 400_000; // same limits as the server
  const BG_MAX = 950_000;

  /* ---------- Talking to the server ---------- */
  async function api(method, path, body) {
    const json = body === undefined ? undefined : JSON.stringify(body);
    const response = await fetch("/api/" + path, {
      method,
      headers: json ? { "Content-Type": "application/json" } : {},
      body: json,
      credentials: "same-origin",
      keepalive: !json || json.length < 60_000, // lets a small save finish even if the page changes
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "server");
    return data;
  }

  // Send a change in the background; if it fails, tell the student
  function save(method, path, body) {
    return api(method, path, body).catch((err) => {
      console.error("Could not save:", err);
      if (window.UI && window.t) UI.toast(t("err.save"));
    });
  }

  const ready = api("GET", "state")
    .then((data) => { state = data; })
    .catch((err) => console.error("Could not reach the '3urfti server. Run `npm start` and open http://localhost:8080", err));

  // Load the page's own scripts, in order, once the server has answered
  function start(files) {
    ready.then(() => files.forEach((src) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = false; // keep them in order
      document.body.appendChild(script);
    }));
  }

  /* ---------- Profiles ---------- */
  // The 24 sample students plus real students from the server (🔒 the server only sends your own gender)
  function allProfiles() {
    const byId = new Map(SAMPLE_PROFILES.map((p) => [p.id, p]));
    state.users.forEach((u) => byId.set(u.id, u));
    return [...byId.values()];
  }
  function findById(id) { return allProfiles().find((p) => p.id === id) || null; }
  function current() { return state.meId ? findById(state.meId) : null; }

  // My own profile in the copy, ready to change
  function mine() {
    let me = state.users.find((u) => u.id === state.meId);
    if (!me) {
      me = structuredClone(findById(state.meId));
      state.users.push(me);
    }
    return me;
  }

  function setLook(id, changes) {
    const me = mine();
    me.look = { ...me.look, ...changes };
    save("PATCH", "me", { look: changes });
    return me.look;
  }

  // Pass null to remove the photo. Returns false if the photo is too big.
  function setPhoto(id, dataUrl) {
    if (dataUrl && dataUrl.length > PHOTO_MAX) return false;
    mine().photo = dataUrl || null;
    save("PATCH", "me", { photo: dataUrl || null });
    return true;
  }

  // Extra details added later, like where they're from or their budget
  function setDetails(id, changes) {
    Object.assign(mine(), changes);
    save("PATCH", "me", changes);
  }

  // Premium backgrounds (demo only — no real payment)
  function hasPremium() { return Boolean(state.premium); }
  function buyPremium() {
    state.premium = true;
    save("PATCH", "me", { premium: true });
  }

  function bgImage() { return state.bgImage || null; }
  function setBgImage(id, dataUrl) {
    if (dataUrl.length > BG_MAX) return false;
    state.bgImage = dataUrl;
    save("PUT", "me/background", { dataUrl });
    return true;
  }

  // College and major names students typed themselves because they weren't in our lists (no repeats)
  const unique = (names) => [...new Map(names.filter(Boolean).map((n) => [normalizeText(n), n.trim()])).values()];
  function typedColleges() {
    const shown = allProfiles().filter((p) => p.university === "other").map((p) => p.customUni);
    return unique([...shown, ...state.typed.colleges]);
  }
  function typedMajors() {
    const listed = new Set(MAJORS.map((m) => m.en));
    return unique([...allProfiles().map((p) => p.major?.en), ...state.typed.majors]).filter((name) => !listed.has(name));
  }

  /* ---------- Sign up, log in, log out ---------- */
  async function register(data) {
    try {
      const { me } = await api("POST", "auth/register", data);
      return me;
    } catch (err) {
      throw new Error(err.message === "exists" ? "exists" : "register");
    }
  }
  async function login(email, password) {
    const { me } = await api("POST", "auth/login", { email, password });
    return me;
  }
  function loginAs(id) { return api("POST", "auth/demo", { id }); }
  function logout() {
    state.meId = null;
    return api("POST", "auth/logout").catch(() => {});
  }

  /* ---------- Connection requests ---------- */
  // Shape used by the pages: { fromId: { toId: "pending" | "accepted" } }
  function nested() {
    const all = {};
    state.connections.forEach(({ from, to, status }) => { (all[from] = all[from] || {})[to] = status; });
    return all;
  }
  function connections(meId) { return nested()[meId] || {}; }

  function setConnection(fromId, toId, status) {
    state.connections = state.connections.filter((c) => !(c.from === fromId && c.to === toId));
    if (status) state.connections.push({ from: fromId, to: toId, status });
    save("POST", "connections", { from: fromId, to: toId, status: status || null });
  }

  // Where two students stand: "friends" (accepted), "sent" (I asked them), "received" (they asked me) or null
  function relation(meId, otherId) {
    const all = nested();
    const mine = all[meId]?.[otherId];
    const theirs = all[otherId]?.[meId];
    if (mine === "accepted" || theirs === "accepted") return "friends";
    if (mine === "pending") return "sent";
    if (theirs === "pending") return "received";
    return null;
  }

  // Everyone with a given relation to me, e.g. idsWith(me.id, "received")
  function idsWith(meId, kind) {
    const ids = new Set(state.connections.flatMap((c) => (c.from === meId ? [c.to] : c.to === meId ? [c.from] : [])));
    return [...ids].filter((id) => relation(meId, id) === kind);
  }

  function accept(meId, otherId) { setConnection(meId, otherId, "accepted"); setConnection(otherId, meId, "accepted"); }
  function decline(meId, otherId) { setConnection(otherId, meId, null); }

  /* ---------- Chat messages ---------- */
  function messages(meId, otherId) {
    return state.messages.filter((m) => (m.from === meId && m.to === otherId) || (m.from === otherId && m.to === meId));
  }
  function sendMessage(fromId, toId, text) {
    state.messages.push({ from: fromId, to: toId, text, at: Date.now() });
    save("POST", "messages", { from: fromId, to: toId, text });
  }

  // Demo only: give a new student a couple of requests to answer, just once
  function seedRequests(meId, fromIds) {
    if (state.seeded) return;
    fromIds.forEach((id) => { if (!relation(meId, id)) setConnection(id, meId, "pending"); });
    state.seeded = true;
    save("PATCH", "me", { seeded: true });
  }

  return { ready, start, allProfiles, findById, setDetails, typedColleges, typedMajors, register, login, loginAs, current, logout,
    connections, setConnection, setLook, setPhoto, hasPremium, buyPremium, bgImage, setBgImage,
    relation, idsWith, accept, decline, messages, sendMessage, seedRequests };
})();
