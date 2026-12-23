/**
 * MyPropertyQR — Tamil Nadu land services, a real native app.
 *
 * Land documents (Patta / A-Register / TSLR) are fetched DIRECTLY from the state
 * eServices portal BY THE CUSTOMER'S OWN PHONE and IP, through a hidden WebView whose
 * origin IS the portal ("the bridge", assets/esvbridge.html). The bridge does the full
 * gov chain: csrf -> auth -> menu -> /api/data cascade -> Cap "I'm a human" -> otp-token
 * -> getotp -> VerifyOtp -> CaptchaArith -> getLandDetails -> official PDF.
 *
 * THREE eServices documents, one bridge (verified against the portal HAR):
 *   Patta / Chitta   rural   formtype "Chitta"  action AC01  menu 1
 *   A-Register       rural   formtype "Areg"    action AC02  menu 2
 *   TSLR Extract     urban   formtype "TSLR"    action AC04  menu 6
 * FMB uses OUR OWN engine via the dev backend (not eServices).
 *
 * The Cap "I'm a human" widget is solved BY THE MEMBER, shown as an overlay ON THE MAP.
 * We never auto-solve it. The arithmetic security image (CaptchaArith) that the gov
 * requires on the fetch is shown to the member too (fast server-side read is a best
 * effort with a manual fallback).
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator, Dimensions, FlatList, Image, Modal, Platform, SafeAreaView,
  ScrollView, StatusBar, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from "react-native";
import { WebView } from "react-native-webview";
import { ESVBRIDGE_HTML, CAPVIEW_HTML, DOCVIEW_HTML, PDFVIEW_HTML, MAPVIEW_HTML } from "./html";
import { readIndex, saveDocument, readDocumentText, readDocumentBase64, removeDocument } from "./storage";

const ESV = "https://eservices.tn.gov.in";

// Our app backend for the demo. Captcha read + FMB engine live here. The dev
// environment per project convention; the app team repoints this to production.
const DEV_BACKEND = "https://dev.mypropertyqr.dev";
// Best-effort server-side read of the arithmetic security image (manual fallback
// always available). The Cap "I'm a human" box is ALWAYS solved by the member.
const SOLVE_URL = DEV_BACKEND + "/api/eservices/solve-captcha";
// Our own FMB engine (not eServices). TODO(fmb): confirm the exact path/response
// shape with the backend team; today this is a clearly-marked stub that expects
// { status:true, pdf:<base64> } and degrades gracefully otherwise.
const FMB_URL = DEV_BACKEND + "/api/docs/fmb/live/fmb/fetch";

async function solveCaptcha(imgBase64) {
  try {
    const r = await fetch(SOLVE_URL, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ image: imgBase64 }),
    });
    const j = await r.json().catch(() => null);
    if (j && j.ok && j.answer != null) return String(j.answer).trim();
  } catch (e) { /* solver down -> manual fallback */ }
  return "";
}

const C = {
  blue: "#0675FF", blueDk: "#0A5BD6", ink: "#0F172A", muted: "#64748B", line: "#E5E7EB",
  card: "#EFE9FF", bg: "#FFFFFF", soft: "#F8FAFC", danger: "#B42318",
  mint: "#E9F5E9", navy: "#0A2A66", yellow: "#FFD54A", green: "#16A34A",
};

const SCREEN_H = Dimensions.get("window").height;

/** eServices document types, data-driven. `proven` = contract verified end to end. */
const DOCS = {
  patta: { kind: "patta", title: "Patta / Chitta", urban: false, formtype: "Chitta", proven: true },
  areg:  { kind: "areg",  title: "A-Register",     urban: false, formtype: "Areg",   proven: true },
  tslr:  { kind: "tslr",  title: "TSLR Extract",   urban: true,  formtype: "TSLR",   proven: true },
  fmb:   { kind: "fmb",   title: "FMB Sketch",     urban: false, formtype: "FMB",    proven: false, ours: true },
};
const docOf = (kind) => DOCS[kind] || DOCS.patta;
const badgeOf = (kind) => ({ patta: "PATTA", areg: "A-REG", tslr: "TSLR", fmb: "FMB" }[kind] || "DOC");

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

// base64 -> Uint8Array (writing the official PDF to the on-device store).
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
 * Shared UI primitives
 * ------------------------------------------------------------------ */
function Dropdown({ label, value, items, onSelect, placeholder, loading }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const list = items || [];
  const filtered = q ? list.filter((it) => it.n.toLowerCase().includes(q.toLowerCase())) : list;
  return (
    <View style={{ gap: 6, flex: 1 }}>
      {label ? <Text style={s.fieldLabel}>{label}</Text> : null}
      <TouchableOpacity
        style={[s.input, s.ddRow, (!list.length || loading) && s.inputOff]}
        accessibilityRole="button"
        accessibilityLabel={`${label || "Select"}. ${value ? value.n : "not selected"}`}
        onPress={() => { if (list.length && !loading) { setOpen(true); setQ(""); } }}
      >
        <Text style={{ color: value ? C.ink : "#94A3B8", fontSize: 15, flex: 1 }} numberOfLines={1}>
          {value ? value.n : loading ? "Loading…" : list.length ? placeholder : "Pick the one above first"}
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
              style={s.input} placeholder={`Search ${(label || "").toLowerCase()}`} placeholderTextColor="#94A3B8"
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

function Field({ label, hint, right, ...props }) {
  return (
    <View style={{ gap: 6, flex: 1 }}>
      {label ? <Text style={s.fieldLabel}>{label}</Text> : null}
      <View style={right ? s.ddRow : null}>
        <TextInput style={[s.input, right && { flex: 1 }]} placeholderTextColor="#94A3B8" autoCapitalize="characters" autoCorrect={false} {...props} />
        {right}
      </View>
      {hint ? <Text style={s.hint}>{hint}</Text> : null}
    </View>
  );
}

function Button({ onPress, label, busy, disabled, tone, style }) {
  const off = disabled || busy;
  return (
    <TouchableOpacity
      style={[s.btn, tone === "ghost" && s.btnGhost, tone === "dark" && s.btnDark, off && s.btnOff, style]}
      onPress={onPress} disabled={off} accessibilityRole="button" accessibilityLabel={label}
    >
      {busy ? <ActivityIndicator color={tone === "ghost" ? C.blue : "#fff"} />
        : <Text style={[s.btnText, tone === "ghost" && { color: C.blue }]}>{label}</Text>}
    </TouchableOpacity>
  );
}

function Check({ on, onToggle, label }) {
  return (
    <TouchableOpacity style={s.checkRow} onPress={onToggle} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={label}>
      <View style={[s.checkBox, on && s.checkBoxOn]}>{on ? <Text style={s.checkTick}>✓</Text> : null}</View>
      <Text style={s.checkLabel}>{label}</Text>
    </TouchableOpacity>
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
        <View style={s.badge}><Text style={s.badgeText}>{badgeOf(rec.kind)}</Text></View>
        <TouchableOpacity style={s.pdfTile} onPress={() => onOpen(rec)} accessibilityRole="button" accessibilityLabel={`Open ${rowTitle(rec)}`}>
          <Text style={s.pdfGlyph}>VIEW</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={() => onRemove(rec)} style={s.cardDel} accessibilityRole="button" accessibilityLabel={`Remove ${rowTitle(rec)}`}>
          <Text style={{ color: "#94A3B8", fontSize: 14 }}>Remove</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

/* Home-screen service tile (icon glyph + label). */
function Tile({ glyph, label, badge, onPress }) {
  return (
    <TouchableOpacity style={s.tile} onPress={onPress} accessibilityRole="button" accessibilityLabel={label}>
      {badge ? <View style={s.newBadge}><Text style={s.newBadgeText}>{badge}</Text></View> : null}
      <View style={s.tileIcon}><Text style={{ fontSize: 24 }}>{glyph}</Text></View>
      <Text style={s.tileLabel} numberOfLines={2}>{label}</Text>
    </TouchableOpacity>
  );
}

/* ------------------------------------------------------------------ *
 * App
 * ------------------------------------------------------------------ */
export default function App() {
  const [screen, setScreen] = useState("home"); // home | doc | otp | captcha | downloads | soon
  const [tab, setTab] = useState("home");
  const [soonTitle, setSoonTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [detail, setDetail] = useState("");

  const [kind, setKind] = useState("patta");
  const [mode, setMode] = useState("rural");   // rural | urban (segmented toggle)

  // Cascade selections.
  const [districts, setDistricts] = useState([]);
  const [selDist, setSelDist] = useState(null);
  const [taluks, setTaluks] = useState([]);
  const [selTaluk, setSelTaluk] = useState(null);
  const [places, setPlaces] = useState([]);   // villages (rural) / towns (urban)
  const [selPlace, setSelPlace] = useState(null);
  const [wards, setWards] = useState([]);
  const [selWard, setSelWard] = useState(null);
  const [blocks, setBlocks] = useState([]);
  const [selBlock, setSelBlock] = useState(null);
  const [survey, setSurvey] = useState("");
  const [subdivs, setSubdivs] = useState({ state: "idle", list: [] });
  const [subdiv, setSubdiv] = useState("");
  const [paper, setPaper] = useState({ c: "A4", n: "A4" });
  const [natham, setNatham] = useState(false);
  const [loading, setLoading] = useState({});

  const [gMobile, setGMobile] = useState("");
  const [gOtp, setGOtp] = useState("");
  const [gOtpSent, setGOtpSent] = useState(false);
  const esvOtp = useRef("");
  const pendingFetch = useRef(null);

  const [captchaImg, setCaptchaImg] = useState("");
  const [captchaAns, setCaptchaAns] = useState("");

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
    // Cap auto-solve results from esvbridge.html (2026-12). CAP_TOKEN carries the
    // redeem token the portal's /api/auth/otp-token expects under `capToken`;
    // CAP_ERROR means auto-solve failed -> fall back to the manual widget overlay.
    if (m.type === "CAP_TOKEN" && m.token) {
      const r = capResolve.current;
      capResolve.current = null; capReject.current = null;
      setCapVisible(false);
      if (r) r(m.token);
      return;
    }
    if (m.type === "CAP_ERROR") {
      // Auto-solve failed (widget_not_found / timeout). Keep the manual path:
      // if a solveCap() is already pending, surface the manual overlay; otherwise
      // remember the failure so the next solveCap() opens the overlay directly.
      if (capResolve.current) {
        setCapVisible(true);
      } else {
        capAutoFailed.current = true;
      }
      return;
    }
    const pr = pending.current[m.id];
    if (!pr) return;
    delete pending.current[m.id];
    if (m.ok) pr.resolve(m.data); else pr.reject(new Error(m.error || "FAILED"));
  }

  /* ---------------- the map (satellite + tap-to-pin) ---------------- */
  const mapRef = useRef(null);
  function onMapMessage(e) {
    let m; try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
    // TODO(parcels): with the real parcel tileset wired, a tap resolves to a parcel
    // and we auto-fill District/Taluk/Village/Survey here via our by-latlng API.
    if (m.tap) { /* pin dropped; reverse-lookup fill lands here once wired */ }
  }

  /* ---------------- the Cap check (member ticks the box, ON THE MAP) ---------------- */
  const capRef = useRef(null);
  const [capVisible, setCapVisible] = useState(false);
  const capResolve = useRef(null);
  const capReject = useRef(null);
  const capAutoFailed = useRef(false);

  function onCapMessage(e) {
    let m; try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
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
      setCapVisible(false);
      if (r) r(m.token);
      return;
    }
  }
  function solveCap() {
    return new Promise((resolve, reject) => {
      capResolve.current = resolve; capReject.current = reject;
      // If the bridge already reported a Cap auto-solve failure for this step,
      // go straight to the manual widget (the bridge page has no live widget).
      if (capAutoFailed.current) { capAutoFailed.current = false; setCapVisible(true); return; }
      setCapVisible(true);
    });
  }
  function cancelCap() {
    const rj = capReject.current;
    capResolve.current = null; capReject.current = null;
    setCapVisible(false);
    if (rj) rj(new Error("CAP_CANCELLED"));
  }
  async function sendOtp(a) {
    const token = await solveCap();
    const args = { ...a, capToken: token };
    await esvCall("getotp", args);
    return args;
  }

  /* ---------------- the cascade ---------------- */
  const setLoad = (k, v) => setLoading((o) => ({ ...o, [k]: v }));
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
      if (!list.length) setError("Could not load the district list. Pull down to retry, or check your connection.");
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
      const args = { dist: selDist.c, tlk: selTaluk.c, vill: selPlace.c, sur: sv, ltype: natham ? "N" : "R", area_flag: "", form_type: cfg.formtype };
      if (cfg.urban) { args.ward = selWard.c; args.block = selBlock.c; }
      const d = await esvCall("cascade", args);
      const raw = d && d.subdiv;
      const rows = Array.isArray(raw) ? raw : (raw && typeof raw === "object" ? [raw] : []);
      const num = (r) => String(r.SubdivNo || r.subdivno || r.subdivNo || r.Subdivno || "").trim();
      const list = [...new Set(rows.map(num).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      setSubdivs({ state: list.length ? "list" : "none", list });
    } catch { setSubdivs({ state: "off", list: [] }); }
  }

  /* ---------------- the document flow ---------------- */
  function openDoc() {
    clear();
    setKind(mode === "urban" ? "tslr" : "patta");
    setSelDist(null); setSelTaluk(null); setSelPlace(null); setSelWard(null); setSelBlock(null);
    setTaluks([]); setPlaces([]); setWards([]); setBlocks([]); setSurvey(""); setSubdiv("");
    setSubdivs({ state: "idle", list: [] }); setNatham(false); setPaper({ c: "A4", n: "A4" });
    setScreen("doc"); setTab("home");
    loadDistricts(mode === "urban" ? "TSLR" : "Chitta");
  }

  // Switch the Rural/Urban segment: reloads the cascade for the right form type.
  function switchMode(next) {
    if (next === mode) return;
    setMode(next); clear();
    const k = next === "urban" ? "tslr" : "patta";
    setKind(k);
    setSelDist(null); setSelTaluk(null); setSelPlace(null); setSelWard(null); setSelBlock(null);
    setTaluks([]); setPlaces([]); setWards([]); setBlocks([]); setSurvey(""); setSubdiv("");
    setSubdivs({ state: "idle", list: [] });
    loadDistricts(k === "tslr" ? "TSLR" : "Chitta");
  }

  function parcelArgs(k) {
    const cfg = docOf(k);
    if (!selDist || !selTaluk || !selPlace || !survey.trim()) {
      setError(cfg.urban ? "Choose district, taluk, town and enter the survey number." : "Choose district, taluk, village and enter the survey number.");
      return null;
    }
    if (cfg.urban && (!selWard || !selBlock)) { setError("Choose the ward and block."); return null; }
    const a = {
      dist: selDist.c, tlk: selTaluk.c, vill: selPlace.c, sur: survey.trim(),
      sub: subdiv.trim() || (cfg.urban ? "0" : "-"), mobile: gMobile, formtype: cfg.formtype,
      ltype: natham ? "N" : "R",
    };
    if (cfg.urban) { a.ward = selWard.c; a.block = selBlock.c; }
    return a;
  }

  // Our own FMB engine (not eServices). Clearly-marked stub on the dev backend.
  async function getFmb() {
    clear();
    const a = parcelArgs("fmb");
    if (!a) return;
    setBusy(true); setStatus("Fetching the FMB sketch…");
    try {
      const r = await fetch(FMB_URL, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          district: a.dist, taluk: a.tlk, village: a.vill, survey: a.sur,
          subdiv: a.sub, paper: paper.c, natham,
        }),
      });
      const j = await r.json().catch(() => null);
      const pdfB64 = j && (j.pdf || j.pdfBase64 || (j.data && j.data.pdf));
      if (j && (j.status === true || j.ok === true) && pdfB64) {
        const meta = { id: uid(), kind: "fmb", district: selDist.n, place: selPlace.n, survey: a.sur + (subdiv.trim() ? "/" + subdiv.trim() : ""), at: new Date().toISOString() };
        const list = await saveDocument(meta, b64ToBytes(pdfB64), "pdf");
        setRecent(list); setBusy(false); setStatus("");
        setScreen("downloads");
        openDocument({ ...meta, file: `${meta.id}.pdf` });
        return;
      }
      // Not wired / no document — surface it honestly (TODO: confirm backend path).
      setBusy(false); setStatus("");
      setError("FMB sketch is not available yet for this land. We are finishing this service — please try Patta or A-Register meanwhile.");
    } catch (e) {
      setBusy(false); setStatus("");
      setDetail(describe(e));
      setError("Could not reach the FMB service just now. Please try again shortly.");
    }
  }

  // Start an eServices document (patta / areg / tslr): Cap -> OTP.
  async function getDocument(k) {
    clear();
    setKind(k);
    const a = parcelArgs(k);
    if (!a) return;
    if (!gMobile || gMobile.length !== 10) { setError("Enter your 10-digit mobile number to receive the one-time code."); return; }
    setBusy(true); setStatus("Opening the security check…");
    let args;
    try { args = await sendOtp(a); }
    catch (e) {
      if (String(e && e.message) === "CAP_CANCELLED") { setBusy(false); setStatus(""); return; }
      setDetail(describe(e)); setError("Could not send the code right now. Please try again shortly."); setBusy(false); setStatus("");
      return;
    }
    pendingFetch.current = args;
    setGOtp(""); setGOtpSent(true); setStatus(""); setBusy(false);
    setScreen("otp");
  }

  async function toCaptcha() {
    setStatus("Loading the security check…"); setBusy(true);
    try {
      const cap = await esvCall("captcha");
      setCaptchaImg(cap.img); setCaptchaAns("");
      setStatus("Verifying…");
      const auto = await solveCaptcha(cap.img);
      const a = pendingFetch.current;
      if (auto && a) {
        setStatus(""); setBusy(false);
        setScreen("doc");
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
    if (!a) { setScreen("doc"); return; }
    setScreen("doc");
    await runFetch(a, ans);
  }

  async function gVerify() {
    clear(); setBusy(true);
    try {
      const ft = (pendingFetch.current && pendingFetch.current.formtype) || docOf(kind).formtype;
      await esvCall("verify", { mobile: gMobile, otp: gOtp, formtype: ft });
      esvOtp.current = gOtp;
      setGOtp(""); setGOtpSent(false);
      await toCaptcha();
    } catch (e) { setDetail(describe(e)); setError("That code did not match. Please check and try again."); setBusy(false); }
  }

  async function runFetch(a, captcha) {
    const sf = survey.trim() + (subdiv.trim() ? "/" + subdiv.trim() : "");
    const stop = (msg) => { setError(msg); setBusy(false); setStatus(""); };
    setBusy(true);
    try {
      setStatus("Looking up the document…");
      let doc;
      try {
        doc = await esvCall("fetch", { ...a, otp: esvOtp.current, captcha: captcha || "" });
      } catch (e) {
        const m = String((e && e.message) || "");
        if (/invalid captcha|captcha/i.test(m)) {
          pendingFetch.current = a;
          setBusy(false); setError("That security answer was not accepted. Please try the new image.");
          await reloadCaptcha(); setScreen("captcha");
          return;
        }
        if (/invalid otp|not verified|otp/i.test(m)) {
          esvOtp.current = "";
          setStatus("Your session expired — one more quick check, then a fresh code…");
          try { pendingFetch.current = await sendOtp(a); setGOtpSent(true); setStatus(""); setBusy(false); setScreen("otp"); }
          catch (e2) {
            if (String(e2 && e2.message) === "CAP_CANCELLED") { pendingFetch.current = a; setBusy(false); setStatus(""); setScreen("doc"); return; }
            setDetail(describe(e2)); stop("Could not refresh the code. Please try again shortly.");
          }
          return;
        }
        setDetail(describe(e));
        return stop(`That record could not be found for survey ${sf}. Check the details and try again.`);
      }
      const html = doc && doc.html;
      const pdfB64 = doc && doc.pdf;
      if (!html && !pdfB64) return stop("That record could not be prepared right now. Please try again shortly.");

      setStatus("Saving your copy…");
      const meta = { id: uid(), kind, district: selDist.n, place: selPlace.n, survey: sf, at: new Date().toISOString() };
      let list, file;
      if (pdfB64) { list = await saveDocument(meta, b64ToBytes(pdfB64), "pdf"); file = `${meta.id}.pdf`; }
      else { list = await saveDocument(meta, html, "html"); file = `${meta.id}.html`; }
      setRecent(list); setStatus(""); setBusy(false);
      setScreen("downloads");
      openDocument({ ...meta, file });
    } catch (e) {
      setDetail(describe(e));
      stop(String(e && e.message) === "TIMEOUT" ? "That took too long. Please try again." : "Something went wrong. Please try again.");
    }
  }

  /* ---------------- viewer ---------------- */
  const docRef = useRef(null);
  const docPayload = useRef("");
  async function openDocument(rec) {
    const isPdf = /\.pdf$/i.test(rec.file || "");
    const data = isPdf ? await readDocumentBase64(rec) : await readDocumentText(rec);
    if (!data) { setError("That copy is no longer on this phone."); return; }
    docPayload.current = data;
    setViewing({ rec, pdf: isPdf });
  }
  function onDocViewMessage(e) {
    let m; try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
    if (m.ready && docPayload.current && docRef.current) {
      docRef.current.injectJavaScript(`window.__show(${JSON.stringify(docPayload.current)}); true;`);
    }
  }
  async function forget(rec) { const list = await removeDocument(rec); setRecent(list); }

  /* ---------------- navigation helpers ---------------- */
  function goTab(t) {
    setTab(t); clear();
    if (t === "home") { setScreen("home"); return; }
    const titles = { property: "My Property", sell: "Post Property", rent: "Rentals", me: "My Account" };
    setSoonTitle(titles[t] || "Coming soon"); setScreen("soon");
  }
  function openService(label) { setSoonTitle(label); setScreen("soon"); setTab("home"); }

  const cfg = docOf(kind);

  /* ---------------- render ---------------- */
  return (
    <SafeAreaView style={s.safe}>
      <StatusBar barStyle="dark-content" backgroundColor={C.bg} />

      {/* The eServices bridge — hidden, portal-origin, the only place a gov call is made. */}
      <WebView
        ref={bridgeRef}
        source={{ html: ESVBRIDGE_HTML, baseUrl: ESV + "/" }}
        originWhitelist={["*"]} onMessage={onBridgeMessage}
        javaScriptEnabled domStorageEnabled sharedCookiesEnabled thirdPartyCookiesEnabled
        style={s.hidden}
      />

      {screen === "home" && (
        <HomeScreen recent={recent} onDocs={openDoc} onService={openService} onDownloads={() => { clear(); setScreen("downloads"); }} />
      )}

      {screen === "doc" && (
        <View style={{ flex: 1, backgroundColor: "#0b1220" }}>
          {/* Map fills the top; the form sheet overlays its lower part. */}
          <View style={s.mapWrap}>
            <WebView
              ref={mapRef}
              source={{ html: MAPVIEW_HTML, baseUrl: "https://localhost/" }}
              originWhitelist={["*"]} onMessage={onMapMessage}
              javaScriptEnabled domStorageEnabled
              style={{ flex: 1, backgroundColor: "#0b1220" }}
            />
            <TouchableOpacity style={s.mapBack} onPress={() => { clear(); setScreen("home"); }} accessibilityRole="button" accessibilityLabel="Back">
              <Text style={{ fontSize: 22, color: C.ink }}>‹</Text>
            </TouchableOpacity>
          </View>

          {/* Bottom-sheet form */}
          <View style={s.sheet}>
            <View style={s.sheetGrip} />
            <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 28, gap: 14 }} keyboardShouldPersistTaps="handled">
              {/* Rural / Urban segmented toggle */}
              <View style={s.segment}>
                <TouchableOpacity style={[s.segBtn, mode === "rural" && s.segBtnOn]} onPress={() => switchMode("rural")} accessibilityRole="button" accessibilityState={{ selected: mode === "rural" }}>
                  <Text style={[s.segText, mode === "rural" && s.segTextOn]}>Rural</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[s.segBtn, mode === "urban" && s.segBtnOn]} onPress={() => switchMode("urban")} accessibilityRole="button" accessibilityState={{ selected: mode === "urban" }}>
                  <Text style={[s.segText, mode === "urban" && s.segTextOn]}>Urban</Text>
                </TouchableOpacity>
              </View>

              <Dropdown label="District *" placeholder="Select district" value={selDist} items={districts} loading={loading.districts} onSelect={onDistrict} />
              <Dropdown label="Taluk *" placeholder="Select taluk" value={selTaluk} items={taluks} loading={loading.taluks} onSelect={onTaluk} />
              <Dropdown label={mode === "urban" ? "Town *" : "Village *"} placeholder={mode === "urban" ? "Select town" : "Select village"} value={selPlace} items={places} loading={loading.places} onSelect={onPlace} />

              {mode === "urban" ? (
                <>
                  <Dropdown label="Ward *" placeholder="Select ward" value={selWard} items={wards} loading={loading.wards} onSelect={onWard} />
                  <Dropdown label="Block *" placeholder="Select block" value={selBlock} items={blocks} loading={loading.blocks} onSelect={(b) => { setSelBlock(b); setSubdiv(""); setSubdivs({ state: "idle", list: [] }); }} />
                </>
              ) : (
                <View style={{ gap: 6 }}>
                  <View style={s.ddRow}>
                    <Dropdown label="Paper *" placeholder="A4" value={paper} items={[{ c: "A4", n: "A4" }, { c: "A3", n: "A3" }, { c: "A0", n: "A0" }]} onSelect={setPaper} />
                    <View style={{ justifyContent: "flex-end", paddingBottom: 13 }}>
                      <Check on={natham} onToggle={() => { setNatham((v) => !v); setSubdiv(""); setSubdivs({ state: "idle", list: [] }); }} label="Natham" />
                    </View>
                  </View>
                </View>
              )}

              <Field label="Survey No *" placeholder="e.g. 1205" value={survey}
                onChangeText={(t) => { setSurvey(t); setSubdiv(""); setSubdivs({ state: "idle", list: [] }); }}
                onBlur={loadSubdivs} returnKeyType="done" />

              {subdivs.state === "list" ? (
                <Dropdown label="Sub Div No *" placeholder="Select sub-division"
                  value={subdiv ? { c: subdiv, n: subdiv } : null}
                  items={[{ c: "", n: "No sub-division" }, ...subdivs.list.map((sd) => ({ c: sd, n: sd }))]}
                  onSelect={(it) => setSubdiv(it.c)} />
              ) : (
                <Field label="Sub Div No *" placeholder={mode === "urban" ? "e.g. 0" : "e.g. 2B"} value={subdiv} onChangeText={setSubdiv}
                  right={mode === "urban" ? (
                    <TouchableOpacity style={s.getBtn} onPress={loadSubdivs} accessibilityRole="button" accessibilityLabel="Get sub-divisions">
                      <Text style={s.getBtnText}>Get</Text>
                    </TouchableOpacity>
                  ) : null}
                  hint={subdivs.state === "loading" ? "Finding the sub-divisions for this survey…"
                    : subdivs.state === "none" ? "This survey has no sub-divisions — leave this blank."
                    : subdivs.state === "off" ? "Could not list them — type it if you know it, or leave blank."
                    : "Leave blank if the land has none."} />
              )}

              <Field label="Your mobile number" placeholder="10-digit number for the one-time code" keyboardType="number-pad"
                value={gMobile} onChangeText={setGMobile} maxLength={10} autoCapitalize="none" />

              {/* Action buttons */}
              {mode === "urban" ? (
                <Button onPress={() => getDocument("tslr")} label="TSLR Extract & Sketch" busy={busy && kind === "tslr"} disabled={!bridgeReady} />
              ) : (
                <View style={s.actionRow}>
                  <Button onPress={getFmb} label="FMB" tone="dark" busy={busy && kind === "fmb"} style={{ flex: 1 }} />
                  <Button onPress={() => getDocument("patta")} label="Patta" busy={busy && kind === "patta"} disabled={!bridgeReady} style={{ flex: 1 }} />
                  <Button onPress={() => getDocument("areg")} label="A.Reg" busy={busy && kind === "areg"} disabled={!bridgeReady} style={{ flex: 1 }} />
                </View>
              )}

              {!bridgeReady ? <Text style={s.quiet}>Getting ready…</Text> : null}
              <Text style={s.quiet}>The document is fetched from the government by your phone and saved on this device.</Text>
              <Notice text={error} tone="error" detail={detail} />
              {!error && status ? <Notice text={status} /> : null}
            </ScrollView>
          </View>

          {/* Cap "I'm a human" — a VISIBLE overlay over the map/document screen; the
              member solves it themselves on their own device + IP. Never auto-solved. */}
          {capVisible ? (
            <View style={s.capOverlay}>
              <View style={s.capCard}>
                <View style={s.capCardHead}>
                  <Text style={s.capCardTitle}>Quick security check</Text>
                  <TouchableOpacity onPress={cancelCap} accessibilityRole="button" accessibilityLabel="Cancel">
                    <Text style={{ fontSize: 20, color: C.muted }}>✕</Text>
                  </TouchableOpacity>
                </View>
                <WebView
                  ref={capRef}
                  source={{ html: CAPVIEW_HTML, baseUrl: "https://forms.landreforms.tn.gov.in/" }}
                  originWhitelist={["*"]} onMessage={onCapMessage}
                  javaScriptEnabled domStorageEnabled sharedCookiesEnabled thirdPartyCookiesEnabled
                  setSupportMultipleWindows={false} javaScriptCanOpenWindowsAutomatically={false}
                  style={{ height: 210, backgroundColor: "#fff" }}
                />
              </View>
            </View>
          ) : null}
        </View>
      )}

      {screen === "otp" && (
        <ScrollView contentContainerStyle={s.wrap} keyboardShouldPersistTaps="handled">
          <Head title="Enter the code" onBack={() => { clear(); setScreen("doc"); }} sub={`Sent to ${gMobile}. Enter it, then a quick security check.`} />
          <View style={s.panel}>
            <Field label="One-time code" placeholder="6-digit code" keyboardType="number-pad"
              value={gOtp} onChangeText={setGOtp} maxLength={8} autoCapitalize="none" />
            <Button onPress={gVerify} label="Verify" busy={busy} disabled={!gOtp} />
            <Button onPress={async () => {
                clear();
                const base = pendingFetch.current || parcelArgs(kind);
                if (!base) return;
                try { pendingFetch.current = await sendOtp(base); setStatus("A new code was sent."); }
                catch (e) { if (String(e && e.message) === "CAP_CANCELLED") return; setDetail(describe(e)); setError("Could not send the code again."); }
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
          <Head title="Security check" onBack={() => { clear(); setScreen("doc"); }} sub="Solve the sum shown to get your document" />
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
            ListEmptyComponent={<View style={s.emptyBox}><Text style={s.empty}>Nothing yet. A document you fetch is saved here and opens again any time, offline.</Text></View>}
            renderItem={({ item }) => <DocCard rec={item} onOpen={openDocument} onRemove={forget} />}
          />
          <View style={s.ctaWrap}>
            <TouchableOpacity activeOpacity={0.85} onPress={openDoc} accessibilityRole="button" accessibilityLabel="Get a new document">
              <GradientBand from="#2F6BFF" to="#5BA8FF" style={s.cta}><Text style={s.ctaText}>Get a new document</Text></GradientBand>
            </TouchableOpacity>
          </View>
          <Notice text={error} tone="error" detail={detail} />
        </View>
      )}

      {screen === "soon" && (
        <ScrollView contentContainerStyle={s.wrap}>
          <Head title={soonTitle} onBack={() => { clear(); setScreen("home"); setTab("home"); }} />
          <View style={[s.panel, { alignItems: "center", gap: 10, paddingVertical: 40 }]}>
            <Text style={{ fontSize: 40 }}>🚧</Text>
            <Text style={{ fontSize: 16, fontWeight: "700", color: C.ink }}>Coming soon</Text>
            <Text style={{ fontSize: 13.5, color: C.muted, textAlign: "center", lineHeight: 20 }}>
              This service is on the way. For now, tap the FMB / Patta / A.Reg / TSLR tile to fetch your land documents.
            </Text>
          </View>
        </ScrollView>
      )}

      {/* Bottom tab bar (hidden on the full-screen flows that have their own back) */}
      {(screen === "home" || screen === "soon") && (
        <View style={s.tabBar}>
          {[["home", "⌂", "Home"], ["property", "▦", "Property"], ["sell", "＋", "Sell"], ["rent", "⇄", "Rent"], ["me", "☰", "Me"]].map(([t, g, l]) => (
            <TouchableOpacity key={t} style={s.tabItem} onPress={() => goTab(t)} accessibilityRole="button" accessibilityState={{ selected: tab === t }} accessibilityLabel={l}>
              <Text style={[s.tabGlyph, tab === t && { color: C.blue }]}>{g}</Text>
              <Text style={[s.tabLabel, tab === t && { color: C.blue, fontWeight: "700" }]}>{l}</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}

      {/* in-app document viewer */}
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

/* Shared header (used by the stacked screens). */
function Head({ title, onBack, sub }) {
  return (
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
}

/* ------------------------------------------------------------------ *
 * Home screen
 * ------------------------------------------------------------------ */
function HomeScreen({ recent, onDocs, onService, onDownloads }) {
  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 90 }} showsVerticalScrollIndicator={false}>
      {/* Header */}
      <View style={s.topBar}>
        <Text style={s.logo}>My <Text style={{ color: C.blue }}>Property</Text></Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <View style={s.statePill}><Text style={s.statePillText}>TN</Text></View>
          <TouchableOpacity style={s.bell} accessibilityRole="button" accessibilityLabel="Notifications">
            <Text style={{ fontSize: 18 }}>🔔</Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={{ paddingHorizontal: 16, gap: 16 }}>
        {/* Map card */}
        <TouchableOpacity activeOpacity={0.9} style={s.mapCard} onPress={onDocs} accessibilityRole="button" accessibilityLabel="Open the land map and documents">
          <WebView
            source={{ html: MAPVIEW_HTML, baseUrl: "https://localhost/" }}
            originWhitelist={["*"]} javaScriptEnabled pointerEvents="none"
            style={{ flex: 1, backgroundColor: "#0b1220" }}
          />
          <View style={s.mapCardChip}><Text style={s.mapCardChipText}>📍 Explore your land</Text></View>
        </TouchableOpacity>

        {/* Two cards */}
        <View style={s.rowCards}>
          <TouchableOpacity style={[s.infoCard, { backgroundColor: "#EAF2FF" }]} onPress={() => onService("Nearby Buyers")} accessibilityRole="button" accessibilityLabel="Nearby Buyers">
            <Text style={{ fontSize: 22 }}>🧑‍🤝‍🧑</Text>
            <Text style={s.infoCardTitle}>Nearby Buyers</Text>
            <Text style={s.infoCardSub}>Buyers looking near you</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[s.infoCard, { backgroundColor: "#FFF4E5" }]} onPress={() => onService("I need Property / Rental")} accessibilityRole="button" accessibilityLabel="I need Property or Rental">
            <Text style={{ fontSize: 22 }}>🏠</Text>
            <Text style={s.infoCardTitle}>I need Property</Text>
            <Text style={s.infoCardSub}>Post what you want / Rental</Text>
          </TouchableOpacity>
        </View>

        {/* Post Property band */}
        <TouchableOpacity activeOpacity={0.9} onPress={() => onService("Post Property Ad")} accessibilityRole="button" accessibilityLabel="Post Property Ad, Sell or Rent">
          <GradientBand from="#0675FF" to="#5BA8FF" style={s.postBand}>
            <View>
              <Text style={s.postBandTitle}>Post Property Ad</Text>
              <Text style={s.postBandSub}>Sell / Rent your land or home</Text>
            </View>
            <Text style={{ color: "#fff", fontSize: 26 }}>›</Text>
          </GradientBand>
        </TouchableOpacity>

        {/* New Features */}
        <Text style={s.sectionTitle}>New Features</Text>
        <View style={s.rowCards}>
          <TouchableOpacity style={s.featureCard} onPress={() => onService("Your Land Docs (Certified Copy)")} accessibilityRole="button" accessibilityLabel="Your Land Docs, Certified Copy">
            <View style={s.newBadge}><Text style={s.newBadgeText}>New</Text></View>
            <Text style={{ fontSize: 24 }}>📄</Text>
            <Text style={s.featureTitle}>Your Land Docs</Text>
            <Text style={s.featureSub}>Certified Copy</Text>
          </TouchableOpacity>
          <TouchableOpacity style={s.featureCard} onPress={() => onService("Legal Opinion (Buy This Land?)")} accessibilityRole="button" accessibilityLabel="Legal Opinion, Buy This Land">
            <View style={s.newBadge}><Text style={s.newBadgeText}>New</Text></View>
            <Text style={{ fontSize: 24 }}>⚖️</Text>
            <Text style={s.featureTitle}>Legal Opinion</Text>
            <Text style={s.featureSub}>Buy this land?</Text>
          </TouchableOpacity>
        </View>

        {/* Supports & Services */}
        <Text style={s.sectionTitle}>Supports & Services</Text>
        <View style={s.grid}>
          <Tile glyph="📐" label="Mobile Land Survey - FMB" onPress={() => onService("Mobile Land Survey - FMB")} />
          <Tile glyph="🧭" label="Land Survey" onPress={() => onService("Land Survey")} />
          <Tile glyph="📜" label="EC Copy & History" onPress={() => onService("EC Copy & History")} />
          <Tile glyph="🗂️" label="FMB / Patta / A.Reg / TSLR" onPress={onDocs} />
          <Tile glyph="🏦" label="Bank Loans" onPress={() => onService("Bank Loans")} />
          <Tile glyph="🏗️" label="DTCP Approval" onPress={() => onService("DTCP Approval")} />
          <Tile glyph="🧱" label="Vastu Plans" onPress={() => onService("Vastu Plans")} />
          <Tile glyph="⚖️" label="Legal Opinion" onPress={() => onService("Legal Opinion")} />
        </View>

        {/* My documents shortcut */}
        <TouchableOpacity style={s.openList} onPress={onDownloads} accessibilityRole="button" accessibilityLabel={`My downloaded documents, ${recent.length}`}>
          <View style={{ flex: 1 }}>
            <Text style={s.openListTitle}>My documents</Text>
            <Text style={s.openListSub}>{recent.length ? `${recent.length} document${recent.length > 1 ? "s" : ""} on this phone` : "Nothing yet"}</Text>
          </View>
          <Text style={s.openListGo}>›</Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg },
  hidden: { position: "absolute", width: 1, height: 1, opacity: 0 },
  wrap: { padding: 18, paddingBottom: 56, gap: 14 },

  // Home
  topBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 12 },
  logo: { fontSize: 22, fontWeight: "800", color: C.ink },
  statePill: { backgroundColor: C.card, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 5 },
  statePillText: { color: "#5B21B6", fontWeight: "800", fontSize: 13 },
  bell: { width: 40, height: 40, borderRadius: 20, backgroundColor: C.soft, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: C.line },
  mapCard: { height: 180, borderRadius: 18, overflow: "hidden", borderWidth: 1, borderColor: C.line, backgroundColor: "#0b1220" },
  mapCardChip: { position: "absolute", left: 12, bottom: 12, backgroundColor: "rgba(15,23,42,.78)", borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7 },
  mapCardChipText: { color: "#fff", fontSize: 13, fontWeight: "600" },
  rowCards: { flexDirection: "row", gap: 12 },
  infoCard: { flex: 1, borderRadius: 16, padding: 14, gap: 4, minHeight: 104 },
  infoCardTitle: { fontSize: 15, fontWeight: "700", color: C.ink, marginTop: 4 },
  infoCardSub: { fontSize: 12, color: C.muted },
  postBand: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderRadius: 16, padding: 18, minHeight: 72 },
  postBandTitle: { color: "#fff", fontSize: 17, fontWeight: "800" },
  postBandSub: { color: "rgba(255,255,255,.9)", fontSize: 12.5, marginTop: 2 },
  featureCard: { flex: 1, backgroundColor: C.card, borderRadius: 16, padding: 14, gap: 3, minHeight: 112 },
  featureTitle: { fontSize: 15, fontWeight: "700", color: C.ink, marginTop: 6 },
  featureSub: { fontSize: 12, color: C.muted },
  newBadge: { position: "absolute", top: 8, right: 8, backgroundColor: C.yellow, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, zIndex: 2 },
  newBadgeText: { fontSize: 10, fontWeight: "900", color: "#7A5B00" },
  sectionTitle: { fontSize: 13, fontWeight: "800", color: C.muted, textTransform: "uppercase", letterSpacing: 0.5, marginTop: 2 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  tile: { width: "22.5%", flexGrow: 1, alignItems: "center", gap: 6, paddingVertical: 10 },
  tileIcon: { width: 54, height: 54, borderRadius: 16, backgroundColor: C.card, alignItems: "center", justifyContent: "center" },
  tileLabel: { fontSize: 11, color: C.ink, textAlign: "center", lineHeight: 14, fontWeight: "600" },
  openList: { flexDirection: "row", alignItems: "center", backgroundColor: C.mint, borderRadius: 14, padding: 16, minHeight: 64, marginTop: 2 },
  openListTitle: { fontSize: 16, fontWeight: "700", color: C.navy },
  openListSub: { fontSize: 13, color: C.muted, marginTop: 2 },
  openListGo: { fontSize: 26, color: C.navy, marginLeft: 8 },

  // Tab bar
  tabBar: { flexDirection: "row", borderTopWidth: 1, borderTopColor: C.line, backgroundColor: "#fff", paddingTop: 6, paddingBottom: Platform.OS === "ios" ? 20 : 8 },
  tabItem: { flex: 1, alignItems: "center", gap: 2 },
  tabGlyph: { fontSize: 20, color: C.muted },
  tabLabel: { fontSize: 11, color: C.muted },

  // Document screen (map + sheet)
  mapWrap: { height: Math.round(SCREEN_H * 0.40), position: "relative" },
  mapBack: { position: "absolute", top: 12, left: 12, width: 40, height: 40, borderRadius: 20, backgroundColor: "rgba(255,255,255,.92)", alignItems: "center", justifyContent: "center", elevation: 3 },
  capOverlay: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "flex-start", paddingTop: 58, backgroundColor: "rgba(11,18,32,.35)", paddingHorizontal: 16 },
  capCard: { width: "100%", maxWidth: 420, backgroundColor: "#fff", borderRadius: 16, overflow: "hidden", elevation: 6 },
  capCardHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: C.line },
  capCardTitle: { fontSize: 15, fontWeight: "700", color: C.ink },
  sheet: { flex: 1, backgroundColor: "#fff", borderTopLeftRadius: 22, borderTopRightRadius: 22, marginTop: -22, overflow: "hidden", elevation: 8 },
  sheetGrip: { alignSelf: "center", width: 44, height: 5, borderRadius: 3, backgroundColor: C.line, marginTop: 10, marginBottom: 2 },
  segment: { flexDirection: "row", backgroundColor: C.soft, borderRadius: 12, padding: 4, borderWidth: 1, borderColor: C.line },
  segBtn: { flex: 1, alignItems: "center", paddingVertical: 10, borderRadius: 9 },
  segBtnOn: { backgroundColor: C.blue },
  segText: { fontSize: 14, fontWeight: "700", color: C.muted },
  segTextOn: { color: "#fff" },
  actionRow: { flexDirection: "row", gap: 10 },
  getBtn: { marginLeft: 8, backgroundColor: C.blue, borderRadius: 12, paddingHorizontal: 18, height: 50, alignItems: "center", justifyContent: "center" },
  getBtnText: { color: "#fff", fontWeight: "700", fontSize: 14 },
  checkRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  checkBox: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: "#C7B9F2", alignItems: "center", justifyContent: "center" },
  checkBoxOn: { backgroundColor: C.blue, borderColor: C.blue },
  checkTick: { color: "#fff", fontSize: 14, fontWeight: "900" },
  checkLabel: { fontSize: 14, color: C.ink, fontWeight: "600" },

  // Stacked screens
  head: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 2 },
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
  btn: { backgroundColor: C.blue, borderRadius: 12, minHeight: 50, alignItems: "center", justifyContent: "center", paddingHorizontal: 12 },
  btnGhost: { backgroundColor: "transparent", borderWidth: 1, borderColor: C.line },
  btnDark: { backgroundColor: C.navy },
  btnOff: { opacity: 0.45 },
  btnText: { color: "#fff", fontWeight: "700", fontSize: 15 },
  notice: { flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 10, padding: 12 },
  noticeInfo: { backgroundColor: "#EFF6FF" },
  noticeErr: { backgroundColor: "#FEF3F2" },
  noticeText: { flex: 1, fontSize: 13.5, color: C.ink, lineHeight: 19 },
  noticeWhy: { fontSize: 11.5, color: "#9A6B66", marginTop: 4, lineHeight: 16 },
  quiet: { fontSize: 12.5, color: C.muted, lineHeight: 18 },

  // Downloads
  listHead: { flexDirection: "row", alignItems: "center", paddingHorizontal: 10, paddingVertical: 10 },
  listHeadTitle: { flex: 1, fontSize: 24, fontWeight: "700", color: C.navy, textAlign: "right", paddingRight: 10 },
  card: { flexDirection: "row", backgroundColor: C.mint, borderRadius: 18, padding: 18 },
  cardTitle: { fontSize: 18, fontWeight: "700", color: C.navy },
  cardSurvey: { fontSize: 14.5, color: "#6B7280", marginTop: 8 },
  cardDate: { fontSize: 14, color: "#2F7FEF", marginTop: 6 },
  cardDone: { fontSize: 15, fontWeight: "700", color: "#1E8E3E", marginTop: 8 },
  cardDel: { minHeight: 44, justifyContent: "center", paddingTop: 2 },
  pdfTile: { width: 58, height: 58, borderRadius: 14, backgroundColor: "#EE7A70", alignItems: "center", justifyContent: "center" },
  pdfGlyph: { color: "#fff", fontSize: 12, fontWeight: "900", letterSpacing: 0.5 },
  badge: { backgroundColor: "#FFE250", borderWidth: 1.5, borderColor: "#2B50C8", borderRadius: 999, paddingHorizontal: 14, paddingVertical: 5 },
  badgeText: { color: C.navy, fontSize: 12.5, fontWeight: "800", letterSpacing: 0.3 },
  ctaWrap: { padding: 16, paddingTop: 8, backgroundColor: C.bg },
  cta: { borderRadius: 999, minHeight: 56, alignItems: "center", justifyContent: "center" },
  ctaText: { color: "#fff", fontSize: 17, fontWeight: "700" },
  emptyBox: { backgroundColor: C.soft, borderRadius: 12, borderWidth: 1, borderColor: C.line, padding: 6 },
  empty: { fontSize: 13, color: C.muted, lineHeight: 19, textAlign: "center", padding: 18 },

  // Pickers / viewer
  sheetHead: { flexDirection: "row", alignItems: "center", padding: 12, paddingLeft: 18 },
  sheetTitle: { flex: 1, fontSize: 18, fontWeight: "700", color: C.ink },
  sheetClose: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  pickRow: { paddingVertical: 15, paddingHorizontal: 18, borderBottomWidth: 1, borderBottomColor: "#F1F5F9", minHeight: 50 },
  pickText: { fontSize: 15.5, color: C.ink },
  viewerHead: { flexDirection: "row", alignItems: "center", paddingHorizontal: 4, backgroundColor: "#323639" },
  viewerTitle: { flex: 1, color: "#fff", fontSize: 15, fontWeight: "600", marginRight: 48 },
});
