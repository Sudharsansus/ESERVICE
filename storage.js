/**
 * ON-DEVICE DOCUMENT STORE — the member's "Recent downloads".
 *
 * A document the member has paid for is written into the app's own private
 * document directory and listed from an index file beside it. Two consequences
 * that matter:
 *   - re-opening a document costs nothing and needs no network. The presigned
 *     URL our S3 hands out lives five minutes; the member's copy does not expire.
 *   - the file never leaves the app. Nothing is written to shared storage, so no
 *     other app, and no browser, can reach it.
 *
 * expo-file-system's current API (SDK 54+): `File`/`Directory`/`Paths` objects,
 * where most operations are synchronous and `write` takes bytes directly. We
 * write a Uint8Array rather than a base64 string so no decoding behaviour is
 * assumed, and read back with `file.base64()` for the viewer.
 */
import { Directory, File, Paths } from "expo-file-system";

const DIR_NAME = "documents";
const INDEX = "index.json";

function dir() {
  const d = new Directory(Paths.document, DIR_NAME);
  try {
    if (!d.exists) d.create({ intermediates: true, idempotent: true });
  } catch {
    /* already there, or created by a racing call — the writes below will tell us if not */
  }
  return d;
}

/** Create-or-replace, then write. `create` throwing because the file exists is not an error here. */
function writeFile(name, data) {
  const f = new File(dir(), name);
  try {
    if (f.exists) f.delete();
  } catch { /* nothing to remove */ }
  try {
    f.create();
  } catch { /* some versions create on first write */ }
  return f.write(data);
}

export async function readIndex() {
  try {
    const f = new File(dir(), INDEX);
    if (!f.exists) return [];
    const txt = await f.text();
    const list = JSON.parse(txt);
    return Array.isArray(list) ? list : [];
  } catch {
    return []; // a corrupt index must never block a fresh download
  }
}

async function writeIndex(list) {
  await writeFile(INDEX, JSON.stringify(list));
}

/**
 * Save a document and put it at the top of the list.
 * `meta` = { id, kind, district, place, survey, at }
 * `data` is a string (for type "html") or a Uint8Array (for "pdf", the default).
 */
export async function saveDocument(meta, data, type) {
  const ext = type === "html" ? "html" : "pdf";
  const file = `${meta.id}.${ext}`;
  await writeFile(file, data);
  const list = await readIndex();
  const next = [{ ...meta, file }, ...list.filter((r) => r.id !== meta.id)].slice(0, 100);
  await writeIndex(next);
  return next;
}

/** The stored document as TEXT (the eServices HTML). null if the file has gone. */
export async function readDocumentText(rec) {
  try {
    const f = new File(dir(), rec.file);
    if (!f.exists) return null;
    return await f.text();
  } catch {
    return null;
  }
}

/** The stored document as base64 (PDF viewer path, kept for compatibility). */
export async function readDocumentBase64(rec) {
  try {
    const f = new File(dir(), rec.file);
    if (!f.exists) return null;
    return await f.base64();
  } catch {
    return null;
  }
}

/**
 * Member sign-in session (the mp_token/mp_mid cookie + mobile). Persisted so the
 * member stays signed in across app backgrounding and restarts, instead of having
 * to log in from scratch every time. Stored in the app's private dir, same as docs.
 */
const SESSION = "session.json";
export async function saveSession(obj) {
  try { await writeFile(SESSION, JSON.stringify(obj || {})); } catch { /* best effort */ }
}
export async function loadSession() {
  try {
    const f = new File(dir(), SESSION);
    if (!f.exists) return null;
    const o = JSON.parse(await f.text());
    return o && o.cookie ? o : null;
  } catch { return null; }
}
export async function clearSession() {
  try { const f = new File(dir(), SESSION); if (f.exists) f.delete(); } catch { /* already gone */ }
}

export async function removeDocument(rec) {
  try {
    const f = new File(dir(), rec.file);
    if (f.exists) f.delete();
  } catch { /* already gone */ }
  const list = (await readIndex()).filter((r) => r.id !== rec.id);
  await writeIndex(list);
  return list;
}
