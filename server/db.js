// '3urfti — the database.
//
// On Google Cloud we use Firestore: Google's database that stores "documents" (like JSON objects)
// inside "collections" (like folders). On your own computer we use a plain file, .data/db.json,
// so you can run and test the site without a Google account.
//
// Both versions have the same six functions, so the rest of the server doesn't care which one it gets.

const fs = require("fs");
const path = require("path");

function firestoreDb() {
  const { Firestore } = require("@google-cloud/firestore");
  const firestore = new Firestore({ ignoreUndefinedProperties: true });
  const docs = (snapshot) => snapshot.docs.map((d) => d.data());

  return {
    kind: "firestore",
    async get(col, id) { const snap = await firestore.collection(col).doc(id).get(); return snap.exists ? snap.data() : null; },
    async set(col, id, doc) { await firestore.collection(col).doc(id).set(doc); },
    async update(col, id, changes) { await firestore.collection(col).doc(id).set(changes, { merge: true }); },
    async remove(col, id) { await firestore.collection(col).doc(id).delete(); },
    async where(col, field, value) { return docs(await firestore.collection(col).where(field, "==", value).get()); },
    async all(col) { return docs(await firestore.collection(col).get()); },
  };
}

function fileDb() {
  const file = path.join(__dirname, "..", ".data", "db.json");
  let data = {};
  try { data = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 1));
  };
  const col = (name) => (data[name] = data[name] || {});
  const copy = (doc) => (doc ? JSON.parse(JSON.stringify(doc)) : null);

  return {
    kind: "file",
    async get(name, id) { return copy(col(name)[id]); },
    async set(name, id, doc) { col(name)[id] = copy(doc); save(); },
    async update(name, id, changes) { col(name)[id] = { ...col(name)[id], ...copy(changes) }; save(); },
    async remove(name, id) { delete col(name)[id]; save(); },
    async where(name, field, value) { return Object.values(col(name)).filter((d) => d[field] === value).map(copy); },
    async all(name) { return Object.values(col(name)).map(copy); },
  };
}

// K_SERVICE is set automatically when the server runs on Cloud Run
const useFirestore = Boolean(process.env.K_SERVICE) || process.env.USE_FIRESTORE === "1";
module.exports = useFirestore ? firestoreDb() : fileDb();
