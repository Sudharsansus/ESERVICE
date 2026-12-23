# HANDOVER — MPQR eServices APK

**Project:** `mpqr-eservices-poc` · **Package:** `com.mpqr.eservicespoc` · **Name:** "MPQR eServices"
**Stack:** Expo SDK 58 · React Native 0.88.1 · React 19.3 · `react-native-webview` 14.0.1 · `expo-file-system` 58
**Status (2026-12-01):** WORKING end-to-end on a real device — dropdowns, OTP, document fetch, official PDF, in-app viewer, session persistence. Confirmed by Sus.

---

## 1. What this app does

Pulls Tamil Nadu land documents — **Patta/Chitta, A-Register, TSLR Extract** — straight from the
state eServices portal (`eservices.tn.gov.in`), for a customer, **from the customer's own phone and IP.**

It is a standalone POC APK (not the main MyProperty app). Three document types only — **no FMB, TSLR
Extract not Sketch.**

---

## 2. The one idea that makes it work — "customer-IP via a same-origin WebView"

The eServices API is **CORS-locked** (only its own pages may call it) and **blocks server/datacenter
IPs**. We beat both by running every government call inside a **hidden WebView whose origin IS the
government site**:

```js
<WebView source={{ html: ESVBRIDGE_HTML, baseUrl: "https://eservices.tn.gov.in/" }} />
```

- `baseUrl` = gov domain ⇒ in-page `fetch()` is **same-origin** ⇒ no CORS, cookies accepted.
- The request **egresses from the phone's IP** — indistinguishable from a citizen in a browser. No
  server of ours ever appears in the government's logs.

React Native (`App.js`) never calls the gov API directly. It posts a job to the bridge via
`postMessage` and gets back `{ok, html, pdf}`. Same model as the Tamil Nilam patta approach.

---

## 3. File map

| File | Role |
|---|---|
| **`App.js`** | The entire RN UI: member login, cascade dropdowns, OTP modal, doc list, viewer. Talks to the bridge through `esvCall()` (postMessage round-trip). ~1,200 lines. |
| **`assets/esvbridge.html`** | **The engine.** Hidden gov-origin WebView. Runs the full API chain (auth → csrf → cascade → otp → verify → getLandDetails → generatePdf). All crypto/fetch lives here. |
| **`assets/pdfview.html`** | In-app PDF viewer (pdf.js). `window.__show(base64)` renders it. |
| **`html.js`** | **Generated.** All WebView HTML bundled as JS string exports: `ESVBRIDGE_HTML`, `PDFVIEW_HTML`, `DOCVIEW_HTML` (HTML doc viewer, inline), `RAZORPAY_HTML` (payment, inline). RN can't `require` raw asset HTML, so it must be imported from here. |
| **`storage.js`** | On-device document store ("Recent downloads") in the app's private dir, plus session persistence (`saveSession`/`loadSession`/`clearSession`). |
| **`index.js` / `app.json`** | Expo entry + config (portrait, `NSAllowsArbitraryLoads`, INTERNET perm). |

> ⚠️ **`html.js` is the #1 footgun.** It is a build artifact. After ANY edit to `assets/esvbridge.html`
> or `assets/pdfview.html`, you MUST regenerate `html.js` or the app ships the old bridge. (The three
> inline strings — bridge comes from the asset, DOCVIEW/RAZORPAY are hand-written in html.js.) A stale
> `html.js` was the cause of more than one "I fixed it but nothing changed" bug.

---

## 4. The government API chain (all inside the bridge)

```
GET  /api/auth/token      → JWT.  Header: secretkey: 8fJrV9xB2sLz3NeYqWTmDk6AgChPXUoQ  (PUBLIC, not a secret)
GET  /csrf/               → XSRF double-submit token
POST /api/data            → cascade dropdowns (multipart FormData)
POST /api/getotp          → send OTP   (action_id bound to doc type)
POST /api/VerifyOtp       → verify OTP (same action_id)
POST /api/getLandDetails  → the document, as HTML (JSON body)
POST /api/generatePdf?fmbUrl=<id>&mid=1  → official downloadable PDF (base64)
```

All POSTs carry: `authorization: Bearer <jwt>`, `x-xsrf-token`, cookie `XSRF-TOKEN=<same value>`,
`x-requested-with`, `nonce`, `timestamp`.

### Contracts that bite (reverse-engineered from HAR — see memory `eservices-api-contracts`)

- **`action_id` is PER DOCUMENT TYPE** and is bound to the OTP on BOTH getotp and VerifyOtp.
  Wrong id → "invalid otp":
  - Patta/Chitta = **AC01** · A-Register = **AC02** · TSLR = **AC04**
- **`form_type`** exact casing or "Validation failed": `Chitta`, `Areg`, `TSLR`.
- **`getLandDetails` payloads are LEAN — any extra field returns an empty 200 body:**
  - Chitta: `{district,taluk,village,ltype:"R",opt_type:"sur",survey,subdiv,pattano:null,name:"",formtype:"Chitta",lang:"en",ono,mobileno}`
  - Areg: drop `opt_type/pattano/name`
  - TSLR: use `ward,block,reg_flag:"-"`, drop `ltype/opt_type`
- **`ono` = the real OTP the customer typed, replayed on every fetch this session.**
- **Cascade response shapes differ:** Patta/Areg = row arrays `[{dcode,dname,dtname}]`; TSLR =
  parallel arrays `{DistrictCode:[...],DistrictName:[...]}` + single values (`wardCode:"001"`). The
  universal `norm()` in `App.js` handles both.
- **Official PDF** (`generatePdf`) is session-light, NO OTP. Body = the doc HTML (content-type
  text/html). We `freeze()` the HTML first (strip `<script>`, `.exclude-pdf`, `#printulr`, `#fmbUrl`)
  so the "Print" button can't call the portal live and trip its "navigate from home page" guard.

---

## 5. The reliability fixes (don't remove these)

1. **Android drops `Set-Cookie` from `/csrf/`** (`loadDataWithBaseURL` strips it). The bridge sets the
   cookie manually: `document.cookie = "XSRF-TOKEN=" + token + "; path=/"`.
2. **Bridge returns the cascade data directly** (`return d;`), NOT `{data:d}`. An earlier double-wrap
   made `norm()` find zero rows → empty dropdowns. This was the deep dropdown bug.
3. **JWT re-auth:** the bridge tracks `SESSION.jwtExp` and re-auths when the token is within 60s of
   expiry (`ready()`), so a long session doesn't 401 mid-flow.
4. **Session persistence** (`storage.js`): login once, stay logged in across app restarts. On boot,
   `loadSession()` restores the cookie + mobile and jumps to home.
5. **OTP replay:** the verified code is kept in `esvOtp.current` and replayed as `ono` on every fetch.
   Sending a placeholder (`"SESSION"`) made `getLandDetails` see `ono:"SESSION"` → "invalid otp" →
   the lapse path re-requested OTP → "Could not refresh the code" cooldown error. Fixed.
6. **Documents open IN-APP, never a system tab:** viewer WebView uses
   `setSupportMultipleWindows={false}`, `javaScriptCanOpenWindowsAutomatically={false}`, and an
   `onShouldStartLoadWithRequest` allow-list (about:blank / data: / eservices.tn.gov.in / cdnjs).

---

## 6. Build & run

```bash
npm install
# android/local.properties must exist:
#   sdk.dir=C:/Users/<you>/AppData/Local/Android/Sdk

cd android
./gradlew assembleRelease                              # universal (all ABIs) ~64MB
./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a   # arm64 only ~20MB (fits a 30MB upload)

# output: android/app/build/outputs/apk/release/app-*.apk
```

This needs a **native build** (WebView + file-system native modules), so Expo Go won't run it.

### After editing a bridge/viewer HTML
Regenerate `html.js` from `assets/*.html` BEFORE building, then `assembleRelease`. Verify the new
bridge is actually in the APK (grep the built bundle / check the placeholder `"SESSION"` count = 0,
remembering Hermes stores non-ASCII strings as UTF-16 so ASCII grep can miss em-dashes).

---

## 7. Known-good / Open

- ✅ Patta, A-Register, TSLR Extract — dropdowns → survey → subdiv → OTP → fetch → PDF → in-app view.
- ✅ Sub-division dropdown, session persistence, OTP replay, official PDF.
- Source zip (no node_modules/build): `C:\Users\sudha\Downloads\mpqr-eservices-poc-source.zip`.
- **Not committed yet:** recent fixes (bridge unwrap, JWT re-auth, universal `norm`, session
  persistence, OTP replay) build on top of commit `1d7a2bb`. Commit after a final device pass.

## 8. Reference
- API contracts (full): memory `eservices-api-contracts.md`.
- HAR sources: `C:\Users\sudha\Downloads\areg&tslr.har`, `patta.har`.
- `secretkey` header value is the portal's own public app key, not a credential of ours.
