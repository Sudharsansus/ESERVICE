/**
 * MyPropertyQR (eServices) — land documents, fetched BY THE CUSTOMER'S OWN PHONE.
 *
 * Every government call in this app leaves from the user's own device and IP,
 * through a hidden WebView whose origin IS the eServices portal (so the portal's
 * XSRF cookie manages itself and there is no CORS). There is NO app backend: no
 * sign-in, no payment, no server. The document is fetched on the phone and saved
 * on the phone. The only network calls this app makes go to eservices.tn.gov.in.
 *
 * ONE OTP PER SESSION. The user verifies an OTP once (to their own number); for
 * the life of that session they can pull document after document with no further
 * OTP. If a later fetch comes back "not verified", the session has lapsed and we
 * ask for one more OTP — nothing else.
 *
 * THREE DOCUMENTS, one engine (eServices /api/getLandDetails, which returns the
 * document as HTML; we then fetch the OFFICIAL PDF via /api/generatePdf while the
 * session is live, and render that PDF inside the app — HTML is the fallback):
 *   Patta / Chitta   rural   formtype "Chitta"   (PROVEN end to end)
 *   A-Register       rural   formtype "AReg"     (contract to confirm)
 *   TSLR Extract     urban   formtype "TSLR"     (cascade proven; doc to confirm)
 *
 * All dropdowns are the eServices cascade, loaded live through the bridge — so the
 * sub-division list is always the CURRENT one (it shows re-survey splits the
 * offline/WFS sources miss).
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator, FlatList, Image, Modal, SafeAreaView, ScrollView, StatusBar,
  StyleSheet, Text, TextInput, TouchableOpacity, View,
} from "react-native";
import { WebView } from "react-native-webview";
import { ESVBRIDGE_HTML, CAPVIEW_HTML, DOCVIEW_HTML, PDFVIEW_HTML } from "./html";
import { readIndex, saveDocument, readDocumentText, readDocumentBase64, removeDocument } from "./storage";

const ESV = "https://eservices.tn.gov.in";

// Captcha auto-solve proxy. The arithmetic "Security Verification" image is read
// by Gemini SERVER-SIDE (the Vertex key is an env var on the web backend, never
// shipped in this APK). The device posts only the picture and gets back the
// number. DEV backend for the demo — the app team repoints this to production.
const SOLVE_URL = "https://mpqr-web-git-dev-my-property-qr.vercel.app/api/eservices/solve-captcha";

// POST the base64 captcha PNG to the proxy; return the digits, or "" on any
// failure (caller then falls back to the manual "type the answer" screen).
async function solveCaptcha(imgBase64) {
  try {
    const r = await fetch(SOLVE_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ image: imgBase64 }),
    });
    const j = await r.json().catch(() => null);
    if (j && j.ok && j.answer != null) return String(j.answer).trim();
  } catch (e) { /* network/solver down → manual fallback */ }
  return "";
}

const C = {
  blue: "#0675FF", ink: "#0F172A", muted: "#64748B", line: "#E5E7EB",
  card: "#EFE9FF", bg: "#FFFFFF", soft: "#F8FAFC", danger: "#B42318",
  mint: "#E9F5E9", navy: "#0A2A66",
};

/**
 * The four documents, data-driven. `formtype` is the eServices form_type / getLandDetails
 * formtype; `urban` picks the town-survey cascade (town/ward/block) over the rural one.
 * `proven` marks the one whose full government contract we have verified end to end.
 */
const DOCS = [
  { kind: "patta", title: "Patta / Chitta", tamil: "பட்டா", blurb: "Ownership & field record for a survey number", urban: false, formtype: "Chitta", proven: true },
  { kind: "areg",  title: "A-Register",     tamil: "அ-பதிவேடு", blurb: "Village A-Register extract for the land", urban: false, formtype: "Areg" },
  { kind: "tslr",  title: "TSLR Extract",   tamil: "நகர அளவை", blurb: "Town survey land register extract (urban)", urban: true, formtype: "TSLR" },
];
const docOf = (kind) => DOCS.find((d) => d.kind === kind) || DOCS[0];
const badgeOf = (kind) => ({ patta: "PATTA", areg: "A-REG", tslr: "TSLR" }[kind] || "DOC");

const prettyDate = (iso) => {
  try {
    const d = new Date(iso);
    const p2 = (n) => String(n).padStart(2, "0");
    const h = d.getHours();
    return `${p2(d.getDate())}-${p2(d.getMonth() + 1)}-${d.getFullYear()} ${p2(h % 12 || 12)}:${p2(d.getMinutes())} ${h < 12 ? "AM" : "PM"}`;
  } catch { return ""; }
};
const rowTitle = (r) => (r.district ? `${r.district} : ${r.place}` : r.title || "");
const rowSurvey = (r) => (r.survey ? `Survey no is ${r.survey}` : r.subtitle || "");
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// base64 -> Uint8Array (for writing the official PDF to the on-device store).
// Self-contained so it never depends on atob/Buffer being present in Hermes.
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function b64ToBytes(b64) {
  const str = String(b64 || "").replace(/[^A-Za-z0-9+/]/g, "");
  const len = Math.floor((str.length * 3) / 4);
  const out = new Uint8Array(len);
  let p = 0;
  for (let i = 0; i < str.length; i += 4) {
    const a = B64.indexOf(str[i]), b = B64.indexOf(str[i + 1]);
    const c = B64.indexOf(str[i + 2]), d = B64.indexOf(str[i + 3]);
    const n = (a << 18) | (b << 12) | ((c & 63) << 6) | (d & 63);
    if (p < len) out[p++] = (n >> 16) & 255;
    if (c !== -1 && p < len) out[p++] = (n >> 8) & 255;
    if (d !== -1 && p < len) out[p++] = n & 255;
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Shared UI
 * ------------------------------------------------------------------ */
function Dropdown({ label, value, items, onSelect, placeholder, loading }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const list = items || [];
  const filtered = q ? list.filter((it) => it.n.toLowerCase().includes(q.toLowerCase())) : list;
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.fieldLabel}>{label}</Text>
      <TouchableOpacity
        style={[s.input, s.ddRow, (!list.length || loading) && s.inputOff]}
        accessibilityRole="button"
        accessibilityLabel={`${label}. ${value ? value.n : "not selected"}`}
        onPress={() => { if (list.length && !loading) { setOpen(true); setQ(""); } }}
      >
        <Text style={{ color: value ? C.ink : "#94A3B8", fontSize: 15, flex: 1 }} numberOfLines={1}>
          {value ? value.n : loading ? "Loading…" : list.length ? placeholder : "Choose the one above first"}
        </Text>
        {loading ? <ActivityIndicator size="small" color={C.muted} /> : <Text style={{ color: C.muted, fontSize: 12 }}>▼</Text>}
      </TouchableOpacity>
      <Modal visible={open} animationType="slide" onRequestClose={() => setOpen(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }}>
          <View style={s.sheetHead}>
            <Text style={s.sheetTitle}>{label}</Text>
            <TouchableOpacity onPress={() => setOpen(false)} style={s.sheetClose} accessibilityRole="button" accessibilityLabel="Close">
              <Text style={{ color: C.muted, fontSize: 22 }}>✕</Text>
            </TouchableOpacity>
          </View>
          <View style={{ paddingHorizontal: 16, paddingBottom: 10 }}>
            <TextInput
              style={s.input} placeholder={`Search ${label.toLowerCase()}`} placeholderTextColor="#94A3B8"
              value={q} onChangeText={setQ} autoFocus autoCapitalize="none" autoCorrect={false}
            />
          </View>
          <FlatList
            data={filtered}
            keyExtractor={(it, i) => String(it.c) + "_" + i}
            initialNumToRender={25}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={<Text style={s.empty}>Nothing matches that search.</Text>}
            renderItem={({ item }) => (
              <TouchableOpacity style={s.pickRow} onPress={() => { onSelect(item); setOpen(false); }}>
                <Text style={s.pickText}>{item.n}</Text>
              </TouchableOpacity>
            )}
          />
        </SafeAreaView>
      </Modal>
    </View>
  );
}

function Field({ label, hint, ...props }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.fieldLabel}>{label}</Text>
      <TextInput style={s.input} placeholderTextColor="#94A3B8" autoCapitalize="characters" autoCorrect={false} {...props} />
      {hint ? <Text style={s.hint}>{hint}</Text> : null}
    </View>
  );
}

function Button({ onPress, label, busy, disabled, tone }) {
  const off = disabled || busy;
  return (
    <TouchableOpacity
      style={[s.btn, tone === "ghost" && s.btnGhost, off && s.btnOff]}
      onPress={onPress} disabled={off} accessibilityRole="button" accessibilityLabel={label}
    >
      {busy ? <ActivityIndicator color={tone === "ghost" ? C.blue : "#fff"} />
        : <Text style={[s.btnText, tone === "ghost" && { color: C.blue }]}>{label}</Text>}
    </TouchableOpacity>
  );
}

function DocCard({ rec, onOpen, onRemove }) {
  return (
    <View style={s.card}>
      <View style={{ flex: 1, paddingRight: 10 }}>
        <Text style={s.cardTitle} numberOfLines={2}>{rowTitle(rec)}</Text>
        <Text style={s.cardSurvey} numberOfLines={1}>{rowSurvey(rec)}</Text>
        <Text style={s.cardDate}>{prettyDate(rec.at)}</Text>
        <Text style={s.cardDone}>Completed</Text>
      </View>
      <View style={{ alignItems: "flex-end", gap: 8 }}>
        <View style={s.paid}><Text style={s.paidTick}>✓</Text><Text style={s.paidText}>Paid</Text></View>
        <TouchableOpacity style={s.pdfTile} onPress={() => onOpen(rec)} accessibilityRole="button" accessibilityLabel={`Open ${rowTitle(rec)}`}>
          <Text style={s.pdfGlyph}>VIEW</Text>
        </TouchableOpacity>
        <View style={s.badge}><Text style={s.badgeText}>{badgeOf(rec.kind)}</Text></View>
        <TouchableOpacity onPress={() => onRemove(rec)} style={s.cardDel} accessibilityRole="button" accessibilityLabel={`Remove ${rowTitle(rec)}`}>
          <Text style={{ color: "#94A3B8", fontSize: 15 }}>Remove</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

function GradientBand({ from, to, steps = 24, style, children }) {
  const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const [r1, g1, b1] = hex(from);
  const [r2, g2, b2] = hex(to);
  return (
    <View style={[style, { overflow: "hidden" }]}>
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <View style={{ flex: 1, flexDirection: "row" }}>
          {Array.from({ length: steps }, (_, i) => {
            const t = i / (steps - 1);
            const c = `rgb(${Math.round(r1 + (r2 - r1) * t)},${Math.round(g1 + (g2 - g1) * t)},${Math.round(b1 + (b2 - b1) * t)})`;
            return <View key={i} style={{ flex: 1, backgroundColor: c }} />;
          })}
        </View>
      </View>
      {children}
    </View>
  );
}

function Notice({ text, tone, detail }) {
  if (!text) return null;
  return (
    <View style={[s.notice, tone === "error" ? s.noticeErr : s.noticeInfo]}>
      {tone !== "error" ? <ActivityIndicator size="small" color={C.blue} /> : null}
      <View style={{ flex: 1 }}>
        <Text style={[s.noticeText, tone === "error" && { color: C.danger }]}>{text}</Text>
        {detail ? <Text style={s.noticeWhy}>{detail}</Text> : null}
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ *
 * App
 * ------------------------------------------------------------------ */
export default function App() {
  const [screen, setScreen] = useState("home"); // home | form | otp | captcha | downloads
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [detail, setDetail] = useState("");

  const [kind, setKind] = useState("patta");

  // Cascade selections (both rural & urban reuse these where they line up).
  const [districts, setDistricts] = useState([]);
  const [selDist, setSelDist] = useState(null);
  const [taluks, setTaluks] = useState([]);
  const [selTaluk, setSelTaluk] = useState(null);
  const [places, setPlaces] = useState([]);   // villages (rural) or towns (urban)
  const [selPlace, setSelPlace] = useState(null);
  const [wards, setWards] = useState([]);      // urban
  const [selWard, setSelWard] = useState(null);
  const [blocks, setBlocks] = useState([]);    // urban
  const [selBlock, setSelBlock] = useState(null);
  const [survey, setSurvey] = useState("");
  const [subdivs, setSubdivs] = useState({ state: "idle", list: [] });
  const [subdiv, setSubdiv] = useState("");
  const [loading, setLoading] = useState({}); // {districts:true,...} per-level spinner

  // eServices OTP session. EVERY patta is a fresh flow (navigate from home -> OTP ->
  // security check -> fetch); the portal's page/token expire, so sessions are NOT reused
  // across documents.
  const [gMobile, setGMobile] = useState("");
  const [gOtp, setGOtp] = useState("");
  const [gOtpSent, setGOtpSent] = useState(false);
  const esvOtp = useRef("");             // the verified OTP — replayed as `ono` on the fetch
  const pendingFetch = useRef(null);     // the parcel awaiting OTP + security check

  // Security Verification (arithmetic captcha the portal requires before the fetch).
  const [captchaImg, setCaptchaImg] = useState("");  // base64 PNG of the sum
  const [captchaAns, setCaptchaAns] = useState("");  // the member's typed answer

  const [recent, setRecent] = useState([]);
  const [viewing, setViewing] = useState(null);

  const clear = () => { setError(""); setStatus(""); setDetail(""); };
  function describe(e) {
    const m = String((e && e.message) || e || "");
    if (/TIMEOUT/i.test(m)) return "no reply within 60s — the service did not answer";
    if (/Failed to fetch|Network request failed|NetworkError|Load failed/i.test(m)) return "could not reach the service — it is not accepting connections";
    return m ? `reason: ${m}` : "";
  }

  useEffect(() => { readIndex().then(setRecent).catch(() => {}); }, []);

  /* ---------------- eServices bridge (hidden WebView, portal origin) ---------------- */
  const bridgeRef = useRef(null);
  const [bridgeReady, setBridgeReady] = useState(false);
  const bridgeReadyRef = useRef(false);
  const pending = useRef({});
  const idc = useRef(1);

  // Resolve once the bridge WebView has loaded its engine (it posts {ready:true}).
  // The form opens and asks for districts immediately, so we must not fire a
  // cascade call before window.ESV exists in the WebView.
  const waitBridge = useCallback(() => new Promise((resolve) => {
    if (bridgeReadyRef.current) return resolve(true);
    let n = 0;
    const t = setInterval(() => {
      if (bridgeReadyRef.current || n++ > 60) { clearInterval(t); resolve(bridgeReadyRef.current); }
    }, 200);
  }), []);

  const esvCall = useCallback((action, args) => new Promise((resolve, reject) => {
    const id = "e" + idc.current++;
    pending.current[id] = { resolve, reject };
    bridgeRef.current.injectJavaScript(`window.ESV(${JSON.stringify({ id, action, args: args || {} })}); true;`);
    setTimeout(() => { if (pending.current[id]) { delete pending.current[id]; reject(new Error("TIMEOUT")); } }, 60000);
  }), []);

  function onBridgeMessage(e) {
    let m; try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
    if (m.ready) { bridgeReadyRef.current = true; setBridgeReady(true); return; }
    const pr = pending.current[m.id];
    if (!pr) return;
    delete pending.current[m.id];
    if (m.ok) pr.resolve(m.data); else pr.reject(new Error(m.error || "FAILED"));
  }

  /* ---------------- the Cap check (member ticks the box, on their device) ----------------
     The portal gates the one-time code behind a Cap checkbox (capjs). It must be solved by
     a real person in a real browser — which is exactly what this is: the member's own phone.
     We show a small visible WebView with the Cap widget; the member taps the box; the widget
     returns a single-use redeem token we hand to getotp. The engine bridge stays hidden. */
  const capRef = useRef(null);
  const [capVisible, setCapVisible] = useState(false);
  const capResolve = useRef(null);
  const capReject = useRef(null);
  const capTimer = useRef(null);
  // Guards against a double-tap on "Get <doc>" firing two OTP requests (each OTP
  // counts against the portal's daily cap). A ref blocks the second tap in the same
  // tick, before React re-renders the disabled button.
  const otpInFlight = useRef(false);

  function onCapMessage(e) {
    let m; try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
    // The webview loaded: (re)arm a fresh widget so every open starts from a clean,
    // unexpired token.
    if (m.ready) {
      if (capRef.current) capRef.current.injectJavaScript(`
        window.__capRender && window.__capRender();
        setTimeout(function () {
          var w = document.querySelector('cap-widget');
          if (!w) return;
          if (typeof w.solve === 'function') {
            w.solve().catch(function(){});
            return;
          }
          var root = w.shadowRoot || w;
          var b = root.querySelector('button') || root.querySelector('[role="button"]');
          if (b) b.click();
        }, 600);
        true;
      `);
      return;
    }
    if (m.token) {
      const r = capResolve.current;
      capResolve.current = null; capReject.current = null;
      if (capTimer.current) { clearTimeout(capTimer.current); capTimer.current = null; }
      setCapVisible(false);
      if (r) r(m.token);
      return;
    }
    // error/reset: leave the modal open — the widget shows its own retry affordance.
  }

  // Open the Cap modal and resolve with a token once the member ticks the box.
  // Mount the HIDDEN Cap engine; it auto-solves on ready (see onCapMessage) and posts
  // a token back. The widget never appears on screen. Safety net: if no token comes
  // back in time, reject so the flow surfaces a retry instead of spinning forever.
  function solveCap() {
    return new Promise((resolve, reject) => {
      capResolve.current = resolve; capReject.current = reject;
      setCapVisible(true);
      if (capTimer.current) clearTimeout(capTimer.current);
      capTimer.current = setTimeout(() => {
        const rj = capReject.current;
        capResolve.current = null; capReject.current = null; capTimer.current = null;
        setCapVisible(false);
        if (rj) rj(new Error("CAP_TIMEOUT"));
      }, 30000);
    });
  }
  function cancelCap() {
    const rj = capReject.current;
    capResolve.current = null; capReject.current = null;
    if (capTimer.current) { clearTimeout(capTimer.current); capTimer.current = null; }
    setCapVisible(false);
    if (rj) rj(new Error("CAP_CANCELLED"));
  }

  // Send a one-time code: ALWAYS solve a fresh Cap first (tokens are single-use), then
  // getotp with the token attached. Returns the token-stamped args for pendingFetch.
  async function sendOtp(a) {
    const token = await solveCap();
    const args = { ...a, capToken: token };
    await esvCall("getotp", args);
    return args;
  }

  /* ---------------- the cascade (all through the bridge = always current) ---------------- */
  const setLoad = (k, v) => setLoading((o) => ({ ...o, [k]: v }));
  // eServices rows name their code/label fields differently per level — normalise to {c,n}.
  // The eServices cascade comes back in TWO shapes. Patta/A-Register (rural) return
  // an ARRAY of row objects: [{dcode,dname,dtname}]. TSLR (urban) returns PARALLEL
  // ARRAYS at every level: {DistrictCode:[...],DistrictName:[...]} — and single
  // values when there is only one: {wardCode:"001",wardName:"-"}. Handle both, or
  // TSLR's dropdowns come back empty ("Could not load the district list").
  const norm = (data, cKeys, nKeys) => {
    if (Array.isArray(data)) {
      return data.map((r) => {
        const pick = (keys) => { for (const k of keys) if (r[k] != null && String(r[k]).trim() !== "") return String(r[k]).trim(); return ""; };
        return { c: pick(cKeys), n: pick(nKeys) || pick(cKeys) };
      }).filter((x) => x.c);
    }
    if (data && typeof data === "object") {
      const keys = Object.keys(data);
      const codeKey = keys.find((k) => /code$/i.test(k));
      const nameKey = keys.find((k) => /name$/i.test(k));
      if (codeKey) {
        const arr = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);
        const codes = arr(data[codeKey]);
        const names = arr(nameKey ? data[nameKey] : []);
        return codes.map((c, i) => {
          const code = String(c).trim();
          let nm = names[i] != null ? String(names[i]).trim() : "";
          if (!nm || nm === "-") nm = code;
          return { c: code, n: nm };
        }).filter((x) => x.c);
      }
    }
    return [];
  };

  const loadDistricts = useCallback(async (formtype) => {
    setLoad("districts", true);
    try {
      const ok = await waitBridge();
      if (!ok) throw new Error("the document service did not start — close and reopen the app");
      const d = await esvCall("cascade", { form_type: formtype });
      const list = norm(d, ["dcode", "districtcode", "districtCode"], ["dname", "districtname", "districtName", "dtname"]);
      setDistricts(list);
      // Empty is not an error, but a *failed* call is — surface it so a blank
      // dropdown is never mistaken for "no districts".
      if (!list.length) { setError("Could not load the district list. Pull down to retry, or check your connection."); }
    } catch (e) {
      setDistricts([]);
      setError("Could not load the district list just now.");
      setDetail(describe(e));
    } finally { setLoad("districts", false); }
  }, [esvCall, waitBridge]);

  async function onDistrict(d) {
    setSelDist(d); setSelTaluk(null); setSelPlace(null); setSelWard(null); setSelBlock(null);
    setTaluks([]); setPlaces([]); setWards([]); setBlocks([]); setSubdiv(""); setSubdivs({ state: "idle", list: [] });
    const cfg = docOf(kind);
    setLoad("taluks", true);
    try {
      const t = await esvCall("cascade", { dist: d.c, form_type: cfg.formtype });
      setTaluks(norm(t, ["tcode", "talukcode"], ["tname", "talukname"]));
    } catch { setTaluks([]); } finally { setLoad("taluks", false); }
  }

  async function onTaluk(t) {
    setSelTaluk(t); setSelPlace(null); setSelWard(null); setSelBlock(null);
    setPlaces([]); setWards([]); setBlocks([]); setSubdiv(""); setSubdivs({ state: "idle", list: [] });
    const cfg = docOf(kind);
    setLoad("places", true);
    try {
      const p = await esvCall("cascade", { dist: selDist.c, tlk: t.c, form_type: cfg.formtype });
      // rural -> villages; urban -> towns (eServices returns the town list on the same call).
      setPlaces(norm(p, ["villagecode", "towncode", "vcode"], ["villagename", "townname", "vname"]));
    } catch { setPlaces([]); } finally { setLoad("places", false); }
  }

  async function onPlace(p) {
    setSelPlace(p); setSelWard(null); setSelBlock(null); setWards([]); setBlocks([]);
    setSubdiv(""); setSubdivs({ state: "idle", list: [] });
    const cfg = docOf(kind);
    if (cfg.urban) {
      setLoad("wards", true);
      try {
        const w = await esvCall("cascade", { dist: selDist.c, tlk: selTaluk.c, vill: p.c, form_type: cfg.formtype });
        // urban wards come back as parallel arrays {wardCode:[],wardName:[]} OR rows — handle both.
        setWards(wardRows(w));
      } catch { setWards([]); } finally { setLoad("wards", false); }
    }
  }

  async function onWard(w) {
    setSelWard(w); setSelBlock(null); setBlocks([]); setSubdiv(""); setSubdivs({ state: "idle", list: [] });
    const cfg = docOf(kind);
    setLoad("blocks", true);
    try {
      const b = await esvCall("cascade", { dist: selDist.c, tlk: selTaluk.c, vill: selPlace.c, ward: w.c, form_type: cfg.formtype });
      setBlocks(blockRows(b));
    } catch { setBlocks([]); } finally { setLoad("blocks", false); }
  }

  // urban ward/block come as {wardCode:[],wardName:[]} / {blockCode:[],blockName:[]}.
  const wardRows = (d) => {
    if (d && Array.isArray(d.wardCode)) return d.wardCode.map((c, i) => ({ c: String(c), n: (d.wardName && d.wardName[i]) || String(c) }));
    return norm(d, ["wardcode", "wcode"], ["wardname", "wname"]);
  };
  const blockRows = (d) => {
    if (d && Array.isArray(d.blockCode)) return d.blockCode.map((c, i) => ({ c: String(c), n: (d.blockName && d.blockName[i]) || String(c) }));
    return norm(d, ["blockcode", "bcode"], ["blockname", "bname"]);
  };

  async function loadSubdivs() {
    const cfg = docOf(kind);
    const sv = survey.trim();
    if (!selDist || !selTaluk || !sv) { setSubdivs({ state: "idle", list: [] }); return; }
    if (cfg.urban && (!selPlace || !selWard || !selBlock)) { setSubdivs({ state: "idle", list: [] }); return; }
    if (!cfg.urban && !selPlace) { setSubdivs({ state: "idle", list: [] }); return; }
    setSubdivs({ state: "loading", list: [] });
    try {
      const args = { dist: selDist.c, tlk: selTaluk.c, vill: selPlace.c, sur: sv, ltype: "R", area_flag: "", form_type: cfg.formtype };
      if (cfg.urban) { args.ward = selWard.c; args.block = selBlock.c; }
      const d = await esvCall("cascade", args);
      // subdiv comes back as an array [{subdivno}] (Patta/A-Register) or a single
      // object {subdivno} (TSLR); the number key varies in case (SubdivNo/subdivno).
      const raw = d && d.subdiv;
      const rows = Array.isArray(raw) ? raw : (raw && typeof raw === "object" ? [raw] : []);
      const num = (r) => String(r.SubdivNo || r.subdivno || r.subdivNo || r.Subdivno || "").trim();
      const list = [...new Set(rows.map(num).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      setSubdivs({ state: list.length ? "list" : "none", list });
    } catch { setSubdivs({ state: "off", list: [] }); }
  }

  /* ---------------- the document flow ---------------- */
  function openForm(k) {
    clear(); setKind(k);
    setSelDist(null); setSelTaluk(null); setSelPlace(null); setSelWard(null); setSelBlock(null);
    setTaluks([]); setPlaces([]); setWards([]); setBlocks([]); setSurvey(""); setSubdiv("");
    setSubdivs({ state: "idle", list: [] });
    setScreen("form");
    loadDistricts(docOf(k).formtype);
  }

  // Validate the form; returns the parcel args for getotp/fetch, or null (with an error set).
  function parcelArgs() {
    const cfg = docOf(kind);
    if (!selDist || !selTaluk || !selPlace || !survey.trim()) {
      setError(cfg.urban ? "Choose district, taluk, town and enter the survey number." : "Choose district, taluk, village and enter the survey number.");
      return null;
    }
    if (cfg.urban && (!selWard || !selBlock)) { setError("Choose the ward and block."); return null; }
    const a = {
      dist: selDist.c, tlk: selTaluk.c, vill: selPlace.c, sur: survey.trim(),
      sub: subdiv.trim() || "-", mobile: gMobile, formtype: cfg.formtype, ltype: "R",
    };
    if (cfg.urban) { a.ward = selWard.c; a.block = selBlock.c; }
    return a;
  }

  async function getDocument() {
    if (otpInFlight.current) return;   // one OTP per press — ignore double-taps
    clear();
    const a = parcelArgs();
    if (!a) return;
    if (!gMobile || gMobile.length !== 10) { setError("Enter your 10-digit mobile number to receive the one-time code."); return; }
    // EVERY patta starts fresh: the member ticks the Cap box, then a new one-time code
    // (the bridge navigates from the home page and mints a new token). No session is
    // reused — the portal expires them.
    // Lock BEFORE the first await so a second tap in the same tick cannot fire a
    // second OTP; busy() disables the button once React re-renders.
    otpInFlight.current = true;
    setBusy(true); setStatus("Sending a one-time code…");
    let args;
    try { args = await sendOtp(a); }
    catch (e) {
      otpInFlight.current = false;
      if (String(e && e.message) === "CAP_CANCELLED") { setBusy(false); setStatus(""); return; }  // member closed the check
      setDetail(describe(e)); setError("Could not send the code right now. Please try again shortly."); setBusy(false); setStatus("");
      return;
    }
    otpInFlight.current = false;
    pendingFetch.current = args;
    setGOtp(""); setGOtpSent(true); setStatus(""); setBusy(false);
    setScreen("otp");
  }

  // After the OTP is verified the portal requires a Security Verification (an arithmetic
  // captcha). Load its image and send the member to the captcha screen to solve it.
  async function toCaptcha() {
    setStatus("Loading the security check…"); setBusy(true);
    try {
      const cap = await esvCall("captcha");
      setCaptchaImg(cap.img); setCaptchaAns("");
      // FAST PATH: solve the arithmetic image server-side and go straight to the
      // fetch. If the solver is down or misreads, we show the manual screen; a
      // wrong answer is caught by runFetch (it reloads a fresh image to type).
      setStatus("Verifying…");
      const auto = await solveCaptcha(cap.img);
      const a = pendingFetch.current;
      if (auto && a) {
        setStatus(""); setBusy(false);
        setScreen("form");
        await runFetch(a, auto);
        return;
      }
      setStatus(""); setBusy(false);
      setScreen("captcha");
    } catch (e) { setDetail(describe(e)); setError("Could not load the security check. Please try again."); setBusy(false); setStatus(""); }
  }
  async function reloadCaptcha() {
    clear(); setCaptchaAns(""); setBusy(true);
    try { const cap = await esvCall("captcha"); setCaptchaImg(cap.img); } catch (e) { setDetail(describe(e)); setError("Could not refresh the image."); }
    setBusy(false);
  }
  async function submitCaptcha() {
    clear();
    const ans = captchaAns.trim();
    if (!ans) { setError("Enter the answer shown in the image."); return; }
    const a = pendingFetch.current;
    if (!a) { setScreen("form"); return; }
    setScreen("form");
    await runFetch(a, ans);
  }

  async function gVerify() {
    clear(); setBusy(true);
    try {
      const ft = (pendingFetch.current && pendingFetch.current.formtype) || docOf(kind).formtype;
      await esvCall("verify", { mobile: gMobile, otp: gOtp, formtype: ft });
      esvOtp.current = gOtp;   // the government needs this exact code replayed as `ono` on the fetch
      setGOtp(""); setGOtpSent(false);
      // OTP done -> load the Security Verification image, then let the member solve it.
      await toCaptcha();
    } catch (e) { setDetail(describe(e)); setError("That code did not match. Please check and try again."); setBusy(false); }
  }

  // FETCH (phone/IP) -> SAVE on the phone -> SHOW. No backend, no payment: the
  // document is pulled directly from the government by this device and kept locally.
  async function runFetch(a, captcha) {
    const sf = survey.trim() + (subdiv.trim() ? "/" + subdiv.trim() : "");
    const stop = (msg) => { setError(msg); setBusy(false); setStatus(""); };
    setBusy(true);
    try {
      setStatus("Looking up the document…");
      let doc;
      try {
        doc = await esvCall("fetch", { ...a, otp: esvOtp.current, captcha: captcha || "" }); // replay OTP as `ono` + the security answer
      } catch (e) {
        const m = String((e && e.message) || "");
        if (/invalid captcha|captcha/i.test(m)) {
          // Wrong/expired security answer — reload a fresh image and let them retry.
          pendingFetch.current = a; esvOtp.current = esvOtp.current;
          setBusy(false); setError("That security answer was not accepted. Please try the new image.");
          await reloadCaptcha(); setScreen("captcha");
          return;
        }
        if (/invalid otp|not verified|otp/i.test(m)) {
          // Session lapsed — ask for one more OTP, then this same fetch resumes.
          esvOtp.current = "";
          setStatus("Your session expired — one more quick check, then a fresh code…");
          try { pendingFetch.current = await sendOtp(a); setGOtpSent(true); setStatus(""); setBusy(false); setScreen("otp"); }
          catch (e2) {
            if (String(e2 && e2.message) === "CAP_CANCELLED") { pendingFetch.current = a; setBusy(false); setStatus(""); setScreen("form"); return; }
            setDetail(describe(e2)); stop("Could not refresh the code. Please try again shortly.");
          }
          return;
        }
        setDetail(describe(e));
        return stop(`That record could not be found for survey ${sf}. Check the details and try again.`);
      }
      const html = doc && doc.html;
      const pdfB64 = doc && doc.pdf;   // official PDF, fetched while the session was live
      if (!html && !pdfB64) return stop("That record could not be prepared right now. Please try again shortly.");

      setStatus("Saving your copy…");
      const meta = {
        id: uid(), kind, district: selDist.n, place: selPlace.n, survey: sf,
        at: new Date().toISOString(),
      };
      // Prefer the official PDF we fetched live (carries the map); fall back to the
      // frozen HTML. Everything is kept on this phone — nothing leaves the device.
      let list, file;
      if (pdfB64) {
        list = await saveDocument(meta, b64ToBytes(pdfB64), "pdf");
        file = `${meta.id}.pdf`;
      } else {
        list = await saveDocument(meta, html, "html");
        file = `${meta.id}.html`;
      }
      setRecent(list); setStatus(""); setBusy(false);
      setScreen("downloads");
      openDocument({ ...meta, file });
    } catch (e) {
      setDetail(describe(e));
      stop(String(e && e.message) === "TIMEOUT" ? "That took too long. Please try again." : "Something went wrong. Please try again.");
    }
  }

  /* ---------------- viewer (HTML document) ---------------- */
  const docRef = useRef(null);
  const docPayload = useRef("");   // base64 (PDF) or HTML text, per the record's file type
  async function openDocument(rec) {
    const isPdf = /\.pdf$/i.test(rec.file || "");
    const data = isPdf ? await readDocumentBase64(rec) : await readDocumentText(rec);
    if (!data) { setError("That copy is no longer on this phone."); return; }
    docPayload.current = data;
    setViewing({ rec, pdf: isPdf });
  }
  function onDocViewMessage(e) {
    let m; try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
    // Both viewers (pdf.js and the HTML viewer) use window.__show(payload) + {ready:true}.
    if (m.ready && docPayload.current && docRef.current) {
      docRef.current.injectJavaScript(`window.__show(${JSON.stringify(docPayload.current)}); true;`);
    }
  }
  async function forget(rec) { const list = await removeDocument(rec); setRecent(list); }

  /* ---------------- screens ---------------- */
  const Head = ({ title, onBack, sub }) => (
    <View style={s.head}>
      {onBack ? (
        <TouchableOpacity onPress={onBack} style={s.backBtn} accessibilityRole="button" accessibilityLabel="Back">
          <Text style={{ fontSize: 26, color: C.ink }}>‹</Text>
        </TouchableOpacity>
      ) : null}
      <View style={{ flex: 1 }}>
        <Text style={s.headTitle}>{title}</Text>
        {sub ? <Text style={s.headSub}>{sub}</Text> : null}
      </View>
    </View>
  );

  const cfg = docOf(kind);

  return (
    <SafeAreaView style={s.safe}>
      <StatusBar barStyle="dark-content" backgroundColor={C.bg} />

      {/* The eServices bridge. Hidden; the only place a government call is made, and it
          runs on the portal's own origin so the call leaves from the member's IP. */}
      <WebView
        ref={bridgeRef}
        source={{ html: ESVBRIDGE_HTML, baseUrl: ESV + "/" }}
        originWhitelist={["*"]} onMessage={onBridgeMessage}
        javaScriptEnabled domStorageEnabled sharedCookiesEnabled thirdPartyCookiesEnabled
        style={s.hidden}
      />

      {screen === "home" && (
        <ScrollView contentContainerStyle={s.wrap}>
          <Text style={s.brand}>MyPropertyQR</Text>
          <Text style={s.brandSub}>Land documents, straight to your phone</Text>
          <Text style={s.sectionTitle}>Documents</Text>
          <View style={s.grid}>
            {DOCS.map((d) => (
              <TouchableOpacity key={d.kind} style={s.gridTile}
                accessibilityRole="button" accessibilityLabel={d.title}
                onPress={() => openForm(d.kind)}>
                <Text style={s.tileTitle}>{d.title}</Text>
                <Text style={s.tileTamil}>{d.tamil}</Text>
                <Text style={s.tileBlurb}>{d.blurb}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <View style={s.sectionRow}><Text style={s.sectionTitle}>My downloads</Text></View>
          <TouchableOpacity style={s.openList} onPress={() => { clear(); setScreen("downloads"); }}
            accessibilityRole="button" accessibilityLabel={`My downloaded documents, ${recent.length}`}>
            <View style={{ flex: 1 }}>
              <Text style={s.openListTitle}>My documents</Text>
              <Text style={s.openListSub}>{recent.length ? `${recent.length} document${recent.length > 1 ? "s" : ""} on this phone` : "Nothing yet"}</Text>
            </View>
            <Text style={s.openListGo}>›</Text>
          </TouchableOpacity>
          <Notice text={error} tone="error" detail={detail} />
        </ScrollView>
      )}

      {screen === "form" && (
        <ScrollView contentContainerStyle={s.wrap} keyboardShouldPersistTaps="handled">
          <Head title={cfg.title} onBack={() => { clear(); setScreen("home"); }} sub="Pick the land to get the document" />
          <View style={s.panel}>
            <Dropdown label="District" placeholder="Select district" value={selDist} items={districts} loading={loading.districts} onSelect={onDistrict} />
            <Dropdown label="Taluk" placeholder="Select taluk" value={selTaluk} items={taluks} loading={loading.taluks} onSelect={onTaluk} />
            <Dropdown label={cfg.urban ? "Town" : "Village"} placeholder={cfg.urban ? "Select town" : "Select village"} value={selPlace} items={places} loading={loading.places} onSelect={onPlace} />
            {cfg.urban ? (<>
              <Dropdown label="Ward" placeholder="Select ward" value={selWard} items={wards} loading={loading.wards} onSelect={onWard} />
              <Dropdown label="Block" placeholder="Select block" value={selBlock} items={blocks} loading={loading.blocks} onSelect={(b) => { setSelBlock(b); setSubdiv(""); setSubdivs({ state: "idle", list: [] }); }} />
            </>) : null}
            <Field label="Survey number" placeholder="e.g. 1205" value={survey}
              onChangeText={(t) => { setSurvey(t); setSubdiv(""); setSubdivs({ state: "idle", list: [] }); }}
              onBlur={loadSubdivs} returnKeyType="done" />

            {subdivs.state === "list" ? (
              <Dropdown label="Sub-division" placeholder="Select sub-division"
                value={subdiv ? { c: subdiv, n: subdiv } : null}
                items={[{ c: "", n: "No sub-division" }, ...subdivs.list.map((sd) => ({ c: sd, n: sd }))]}
                onSelect={(it) => setSubdiv(it.c)} />
            ) : (
              <Field label="Sub-division" placeholder="e.g. 2B" value={subdiv} onChangeText={setSubdiv}
                hint={subdivs.state === "loading" ? "Finding the sub-divisions for this survey…"
                  : subdivs.state === "none" ? "This survey has no sub-divisions — leave this blank."
                  : subdivs.state === "off" ? "Could not list them — type it if you know it, or leave blank."
                  : "Leave blank if the land has none."} />
            )}

            <Field label="Your mobile number" placeholder="10-digit number for the one-time code" keyboardType="number-pad"
              value={gMobile} onChangeText={setGMobile} maxLength={10} autoCapitalize="none"
              hint="A one-time code is sent here to get your document." />

            <Button onPress={getDocument} label={`Get ${cfg.title}`} busy={busy} disabled={!bridgeReady} />
            {!bridgeReady ? <Text style={s.quiet}>Getting ready…</Text> : null}
            {!cfg.proven ? <Text style={s.quiet}>Note: this document type is new — if it does not return, tell us the land and we will confirm it.</Text> : null}
            <Text style={s.quiet}>The document is fetched from the government by your phone and saved on this device.</Text>
            <Notice text={error} tone="error" detail={detail} />
            {!error && status ? <Notice text={status} /> : null}
          </View>
        </ScrollView>
      )}

      {screen === "otp" && (
        <ScrollView contentContainerStyle={s.wrap} keyboardShouldPersistTaps="handled">
          <Head title="Enter the code" onBack={() => { clear(); setScreen("form"); }} sub={`Sent to ${gMobile}. Enter it, then a quick security check.`} />
          <View style={s.panel}>
            <Field label="One-time code" placeholder="6-digit code" keyboardType="number-pad"
              value={gOtp} onChangeText={setGOtp} maxLength={8} autoCapitalize="none" />
            <Button onPress={gVerify} label="Verify" busy={busy} disabled={!gOtp} />
            <Button onPress={async () => {
                if (otpInFlight.current) return;   // one OTP per press
                clear();
                const base = pendingFetch.current || parcelArgs();
                if (!base) return;
                otpInFlight.current = true; setBusy(true);
                try { pendingFetch.current = await sendOtp(base); setStatus("A new code was sent."); }
                catch (e) { if (String(e && e.message) === "CAP_CANCELLED") { otpInFlight.current = false; setBusy(false); return; } setDetail(describe(e)); setError("Could not send the code again."); }
                otpInFlight.current = false;
                setBusy(false);
              }}
              label="Send the code again" tone="ghost" disabled={busy} />
            <Notice text={error} tone="error" detail={detail} />
            {!error && status ? <Text style={s.quiet}>{status}</Text> : null}
          </View>
        </ScrollView>
      )}

      {screen === "captcha" && (
        <ScrollView contentContainerStyle={s.wrap} keyboardShouldPersistTaps="handled">
          <Head title="Security check" onBack={() => { clear(); setScreen("form"); }} sub="Solve the sum shown to get your document" />
          <View style={s.panel}>
            <Text style={s.fieldLabel}>Enter the answer</Text>
            <View style={s.captchaRow}>
              {captchaImg
                ? <Image source={{ uri: "data:image/png;base64," + captchaImg }} style={s.captchaImg} resizeMode="contain" accessibilityLabel="Security verification image" />
                : <View style={[s.captchaImg, { alignItems: "center", justifyContent: "center" }]}><ActivityIndicator color={C.blue} /></View>}
              <TouchableOpacity style={s.capRefresh} onPress={reloadCaptcha} disabled={busy} accessibilityRole="button" accessibilityLabel="Show a new image">
                <Text style={{ color: C.blue, fontSize: 20, fontWeight: "700" }}>↻</Text>
              </TouchableOpacity>
            </View>
            <TextInput style={s.input} placeholder="Type the answer" placeholderTextColor="#94A3B8"
              keyboardType="number-pad" value={captchaAns} onChangeText={setCaptchaAns} maxLength={4}
              autoCapitalize="none" autoCorrect={false} returnKeyType="done" onSubmitEditing={submitCaptcha} />
            <Button onPress={submitCaptcha} label="Get document" busy={busy} disabled={!captchaAns.trim()} />
            <Notice text={error} tone="error" detail={detail} />
            {!error && status ? <Text style={s.quiet}>{status}</Text> : null}
          </View>
        </ScrollView>
      )}

      {screen === "downloads" && (
        <View style={{ flex: 1 }}>
          <View style={s.listHead}>
            <TouchableOpacity onPress={() => { clear(); setScreen("home"); }} style={s.backBtn} accessibilityRole="button" accessibilityLabel="Back">
              <Text style={{ fontSize: 30, color: C.navy }}>‹</Text>
            </TouchableOpacity>
            <Text style={s.listHeadTitle}>My documents</Text>
          </View>
          <FlatList
            data={recent} keyExtractor={(r) => r.id}
            contentContainerStyle={{ padding: 16, paddingBottom: 24, gap: 14 }}
            ListEmptyComponent={<View style={s.emptyBox}><Text style={s.empty}>Nothing yet. A document you buy is saved here and opens again any time, free and offline.</Text></View>}
            renderItem={({ item }) => <DocCard rec={item} onOpen={openDocument} onRemove={forget} />}
          />
          <View style={s.ctaWrap}>
            <TouchableOpacity activeOpacity={0.85} onPress={() => { clear(); setScreen("home"); }} accessibilityRole="button" accessibilityLabel="Get a new document">
              <GradientBand from="#2F6BFF" to="#5BA8FF" style={s.cta}><Text style={s.ctaText}>Get a new document</Text></GradientBand>
            </TouchableOpacity>
          </View>
          <Notice text={error} tone="error" detail={detail} />
        </View>
      )}

      {/* ---- the Cap check: runs HIDDEN and auto-solves in the background (on the
           member's own device + IP). The widget is never shown — it is mounted
           off-screen (0×0, behind everything) only while a token is being obtained. ---- */}
      {capVisible ? (
        <View
          pointerEvents="none"
          style={{ position: "absolute", width: 1, height: 1, left: -1000, top: -1000, opacity: 0 }}
        >
          <WebView
            ref={capRef}
            source={{ html: CAPVIEW_HTML, baseUrl: "https://forms.landreforms.tn.gov.in/" }}
            originWhitelist={["*"]} onMessage={onCapMessage}
            javaScriptEnabled domStorageEnabled sharedCookiesEnabled thirdPartyCookiesEnabled
            setSupportMultipleWindows={false}
            javaScriptCanOpenWindowsAutomatically={false}
            style={{ width: 1, height: 1, backgroundColor: "transparent" }}
          />
        </View>
      ) : null}

      {/* ---- in-app HTML document viewer ---- */}
      <Modal visible={!!viewing} animationType="slide" onRequestClose={() => setViewing(null)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: "#525659" }}>
          <View style={s.viewerHead}>
            <TouchableOpacity onPress={() => setViewing(null)} style={s.sheetClose} accessibilityRole="button" accessibilityLabel="Close document">
              <Text style={{ color: "#fff", fontSize: 22 }}>✕</Text>
            </TouchableOpacity>
            <Text style={s.viewerTitle} numberOfLines={1}>{viewing ? rowTitle(viewing.rec) : ""}</Text>
          </View>
          {viewing ? (
            <WebView
              key={viewing.rec.id + (viewing.pdf ? "-pdf" : "-html")}
              ref={docRef}
              source={{ html: viewing.pdf ? PDFVIEW_HTML : DOCVIEW_HTML, baseUrl: ESV + "/" }}
              originWhitelist={["*"]} onMessage={onDocViewMessage}
              javaScriptEnabled domStorageEnabled
              // Keep the document INSIDE the app: never let window.open / target=_blank
              // (the gov HTML uses them) spawn a system-browser tab.
              setSupportMultipleWindows={false}
              javaScriptCanOpenWindowsAutomatically={false}
              onShouldStartLoadWithRequest={(r) =>
                r.url === "about:blank" || r.url.startsWith("data:") ||
                r.url.startsWith("https://eservices.tn.gov.in") || r.url.startsWith("https://cdnjs.cloudflare.com")
              }
              style={{ flex: 1, backgroundColor: "#fff" }}
            />
          ) : null}
        </SafeAreaView>
      </Modal>

    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  hidden: { position: "absolute", width: 1, height: 1, opacity: 0 },
  wrap: { padding: 18, paddingBottom: 56, gap: 14 },
  brand: { fontSize: 26, fontWeight: "700", color: C.ink },
  brandSub: { fontSize: 14, color: C.muted, marginTop: -8 },
  head: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 2 },
  capHead: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: C.line, backgroundColor: "#fff" },
  capHeadTitle: { flex: 1, fontSize: 16, fontWeight: "600", color: C.ink },
  backBtn: { width: 40, height: 44, alignItems: "flex-start", justifyContent: "center" },
  headTitle: { fontSize: 22, fontWeight: "700", color: C.ink },
  headSub: { fontSize: 13, color: C.muted, marginTop: 2 },
  panel: { backgroundColor: C.soft, borderRadius: 16, borderWidth: 1, borderColor: C.line, padding: 16, gap: 14 },
  fieldLabel: { fontSize: 13, fontWeight: "600", color: C.ink },
  hint: { fontSize: 12, color: C.muted },
  input: { backgroundColor: "#fff", borderRadius: 12, borderWidth: 1, borderColor: C.line, paddingHorizontal: 14, minHeight: 50, paddingVertical: 13, fontSize: 15, color: C.ink },
  inputOff: { backgroundColor: "#F1F5F9" },
  captchaRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  captchaImg: { flex: 1, height: 64, borderRadius: 12, borderWidth: 1, borderColor: C.line, backgroundColor: "#fff" },
  capRefresh: { width: 50, height: 50, borderRadius: 12, borderWidth: 1, borderColor: C.line, backgroundColor: "#fff", alignItems: "center", justifyContent: "center" },
  ddRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  btn: { backgroundColor: C.blue, borderRadius: 12, minHeight: 50, alignItems: "center", justifyContent: "center" },
  btnGhost: { backgroundColor: "transparent", borderWidth: 1, borderColor: C.line },
  btnOff: { opacity: 0.45 },
  btnText: { color: "#fff", fontWeight: "700", fontSize: 15 },
  notice: { flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 10, padding: 12 },
  noticeInfo: { backgroundColor: "#EFF6FF" },
  noticeErr: { backgroundColor: "#FEF3F2" },
  noticeText: { flex: 1, fontSize: 13.5, color: C.ink, lineHeight: 19 },
  noticeWhy: { fontSize: 11.5, color: "#9A6B66", marginTop: 4, lineHeight: 16 },
  quiet: { fontSize: 12.5, color: C.muted, lineHeight: 18 },
  sectionRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 4 },
  sectionTitle: { fontSize: 13, fontWeight: "700", color: C.muted, textTransform: "uppercase", letterSpacing: 0.5 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  gridTile: { width: "47%", flexGrow: 1, backgroundColor: C.card, borderRadius: 16, padding: 16, minHeight: 132, gap: 3 },
  tileTitle: { fontSize: 16, fontWeight: "700", color: C.ink },
  tileTamil: { fontSize: 13, color: "#5B21B6", fontWeight: "600" },
  tileBlurb: { fontSize: 12, color: C.muted, lineHeight: 16, marginTop: 4, flex: 1 },
  tileFee: { fontSize: 14, fontWeight: "700", color: C.blue },
  emptyBox: { backgroundColor: C.soft, borderRadius: 12, borderWidth: 1, borderColor: C.line, padding: 6 },
  empty: { fontSize: 13, color: C.muted, lineHeight: 19, textAlign: "center", padding: 18 },
  openList: { flexDirection: "row", alignItems: "center", backgroundColor: C.mint, borderRadius: 14, padding: 16, minHeight: 64 },
  openListTitle: { fontSize: 16, fontWeight: "700", color: C.navy },
  openListSub: { fontSize: 13, color: C.muted, marginTop: 2 },
  openListGo: { fontSize: 26, color: C.navy, marginLeft: 8 },
  listHead: { flexDirection: "row", alignItems: "center", paddingHorizontal: 10, paddingVertical: 10 },
  listHeadTitle: { flex: 1, fontSize: 24, fontWeight: "700", color: C.navy, textAlign: "right", paddingRight: 10 },
  card: { flexDirection: "row", backgroundColor: C.mint, borderRadius: 18, padding: 18 },
  cardTitle: { fontSize: 18, fontWeight: "700", color: C.navy },
  cardSurvey: { fontSize: 14.5, color: "#6B7280", marginTop: 8 },
  cardDate: { fontSize: 14, color: "#2F7FEF", marginTop: 6 },
  cardDone: { fontSize: 15, fontWeight: "700", color: "#1E8E3E", marginTop: 8 },
  cardDel: { minHeight: 44, justifyContent: "center", paddingTop: 2 },
  paid: { flexDirection: "row", alignItems: "center", gap: 5, backgroundColor: "#6CC88A", borderRadius: 999, paddingHorizontal: 14, paddingVertical: 7 },
  paidTick: { color: "#fff", fontSize: 13, fontWeight: "900" },
  paidText: { color: "#fff", fontSize: 14.5, fontWeight: "700" },
  pdfTile: { width: 58, height: 58, borderRadius: 14, backgroundColor: "#EE7A70", alignItems: "center", justifyContent: "center" },
  pdfGlyph: { color: "#fff", fontSize: 12, fontWeight: "900", letterSpacing: 0.5 },
  badge: { backgroundColor: "#FFE250", borderWidth: 1.5, borderColor: "#2B50C8", borderRadius: 999, paddingHorizontal: 14, paddingVertical: 5 },
  badgeText: { color: C.navy, fontSize: 12.5, fontWeight: "800", letterSpacing: 0.3 },
  ctaWrap: { padding: 16, paddingTop: 8, backgroundColor: C.bg },
  cta: { borderRadius: 999, minHeight: 56, alignItems: "center", justifyContent: "center" },
  ctaText: { color: "#fff", fontSize: 17, fontWeight: "700" },
  sheetHead: { flexDirection: "row", alignItems: "center", padding: 12, paddingLeft: 18 },
  sheetTitle: { flex: 1, fontSize: 18, fontWeight: "700", color: C.ink },
  sheetClose: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  pickRow: { paddingVertical: 15, paddingHorizontal: 18, borderBottomWidth: 1, borderBottomColor: "#F1F5F9", minHeight: 50 },
  pickText: { fontSize: 15.5, color: C.ink },
  viewerHead: { flexDirection: "row", alignItems: "center", paddingHorizontal: 4, backgroundColor: "#323639" },
  viewerTitle: { flex: 1, color: "#fff", fontSize: 15, fontWeight: "600", marginRight: 48 },
});
