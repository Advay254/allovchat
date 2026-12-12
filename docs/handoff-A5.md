# Handoff: where the app redesign stands (end of the A5 session)

Read this first when continuing. It replaces the chat history. Phases A1 to A4 are finished and on `main`. Phase A5 is **partly built and not yet tested**.

## How the owner works (keep doing this)

- Push straight to `main`, in bulk (one commit, many files). He tags releases himself.
- **Never add or push test files or folders.** Test locally from the repository zip and throw the tests away. Do not edit existing test files either; keep the existing CI flow test (`android/test/flow.mjs`) and the Kotlin unit test passing unchanged.
- Plain, human copy. No em dashes in website or app copy. Be honest about what was tested and what was not.
- He uses a phone: anything he has to do by hand must be doable from GitHub in a mobile browser.
- Decisions already made: status icon is the Ghost bubble; the chat title in the app is the guest's temporary name with the link name below it; fonts (Anton, Inter) are fetched from npm in CI, never stored in the repo.
- The redesign brief (`ALLOVCHAT-REDESIGN-PROMPT.md`) and the mockup (`allovchat_app_design.html`) are NOT in the repo. Ask him to upload them again to the new session. The A5 section of the brief lists every feature.

## Done and pushed (A1 to A4)

- **A1** key vault client: `static/vault.js`, `static/vaultui.js`, `static/vault.css`, guest banner, recovery code, restore keys. Docs: `docs/encryption.md`.
- **A2** Android notification with three states, Ghost bubble icon, permissions bridge, branding placeholders. Docs: `docs/branding.md`.
- **A3** the app's own design: `static/app-ui.css`, `static/app-ui.js`, `android/app-ui/app.html` (replaces the website's `app.html` inside the APK only), `android/app/src/main/assets/setup.html` (permissions + sign-in + create account).
- **A4** `static/splash.js` (opening animation), `static/offline.js` (sync feed store), cache-first opening, lazy `chat.js`. Note `splash.js` skips itself when `navigator.webdriver` is true; that is required, otherwise the CI flow test's clicks land on the animation.

## A5: what is built (all untested end to end)

Server side (S3/S4) already exists. Message features: see `docs/messages.md`. Links: `docs/links.md`. Sync: `docs/sync.md`.

- `static/brand.js`: `ChatEnv.pack/unpack`. A message's decrypted text can be a JSON envelope `{"allov":1,"text":...,"q":{mid,text,side},"a":{id,kind,name,type,size,dur}}` so replies and attachments travel inside the encrypted text. Plain messages stay plain.
- `static/chat.js` (shared with the website, so keep the website working): `mountChat(root, base, side, onGone, onBack, opts)`. `opts.rich` enables the app-only features via `window.ChatRich`. New: `sendMessage(text, {quote, att})`, reply bar, quote block, reactions row, deleted marker, disappearing marker and sweep, `decorateMsg`, `models` map, scroll position kept on re-render. react/del/disappear events call `load()`.
- `static/chat-rich.js` (app only): message menu (long press: emoji row, Reply, Copy, Delete for everyone), reactions, photo/file picker and upload (AES-GCM with the chat key, IV first), voice notes (MediaRecorder), disappearing-messages sheet (0, 300, 3600, 86400, 604800 seconds), export chat as text via `AndroidApp.saveFile`.
- `static/offline.js`: IndexedDB `allov-sync` v2 now also stores thread rows (`pinned`, `muted`, `disappear_secs`) and message details; `AllovOffline.threadPrefs()` and `allMessages()`.
- `static/native.js`: attachment downloads bypass the text cache; uploads get a 120 s timeout.
- `static/qr.js`: `qrSvg(text)` draws a QR code locally (byte mode, level M, versions 1 to 10). Verified with OpenCV on 7 strings from 14 to 213 characters. **Not yet used** by `qrSheet` in `app-ui.js`.
- `static/app-ui.js`: chat code loader (chat.js then chat-rich.js), `{rich: true}`, pins and mutes from the account (`rowMenu`, `setChatPref` -> `POST /api/chats/{id}/prefs` with `{pinned}` or `{muted}`), message search over saved messages (`searchMessages`, `hitRow`).
- `static/app-rich.css`: styles for the new elements. `android/app-ui/app.html` links it and has the `i-mute` icon.
- Kotlin (NOT compiled anywhere): `MainActivity.kt` is now a `FragmentActivity`; file chooser, microphone permission, `saveFile` (Storage Access Framework), app lock (`lockAvailable`, `lockEnabled`, `setLock`, native lock view, `FLAG_SECURE`, relock after 30 s away) using `androidx.biometric:biometric:1.1.0`; `Session.lockOn/setLock`; manifest has `RECORD_AUDIO`, `USE_BIOMETRIC`.

## A5: still to do

1. **Links screen** (`app-ui.js`): load `GET /api/links/summary` and merge by `id` with `/api/links`; chips Open, Paused, Expired, Used; show `pending` and `unread`; link menu item "Link lifetime" with expiry choices and a one-time switch (`POST /api/links/{id}/lifetime`, reset used); use `qrSvg` in `qrSheet` instead of the server PNG; Home "Active links" from the summary totals.
2. **Settings** (`app-ui.js` `renderSettings`): typing, read receipts and online status switches (`GET/POST /api/prefs`); App lock switch (`AndroidApp.lockAvailable()`, `lockEnabled()`, `setLock(on)`, re-render on the `allov:lock` event); "Signed-in devices" sheet (`/api/sessions`, revoke one, revoke all others, name this device). Check exact endpoint names and fields in `api.go`, `msgx.go`, `links*.go`.
3. **Test everything in A5.** A guest on a link made by the app is end-to-end encrypted, so drive a real guest through the website page (`/l/{slug}`) in a second browser. Attachments need the server run with an attachment folder (see `attach.go`, env var for the directory) or `GET /api/attach/config` says disabled and the buttons hide.
4. Add `qr.js` to `app.html` if it is loaded eagerly (or lazy-load it in `qrSheet`); it is already in the check lists.
5. Update `android/README.md` and `docs/branding.md` for A5 (new permissions, app lock, attachments).
6. Compile check: nobody has built the Kotlin yet. Run the **Android app** workflow on a fresh run and fix whatever its log reports. Likely suspects: `onShowFileChooser` signature, `BiometricPrompt` with `FragmentActivity`, the `const val` expression in the companion object.
7. Then Phase A6 per the brief.

## Server facts worth knowing

- Message state rows carry `reply_to`, `deleted`, `expires_at`, `attach`, `reactions[{side, body}]`. Live events: `msg`, `react`, `del`, `disappear`.
- Attachments: `GET /api/attach/config`; `POST {base}/attach {kind, data(base64)}` -> `{id, size}`; `GET {base}/attach/{aid}` returns raw bytes. Only encrypted chats may have attachments.
- `POST {base}/react {mid, body}` (empty body removes your reaction), `/unsend {mid}`, `/disappear {secs}`, `/send {body, cid, reply, attach}`.
- `/api/chats` rows do NOT include pinned or muted. The sync feed's thread rows do.
- Guest chat key sealing uses `GET /api/l/{slug}/chat-id` (added in A1).

## Working notes for the sandbox

- The sandbox forgets everything between sessions. To test, rebuild: download the repo zip, get Go from conda-forge (`go-1.27.4-nocgo_*.conda`, unpack with zstd), build with `GOFLAGS=-mod=mod GOPROXY=direct GOSUMDB=off` plus `go mod edit -replace golang.org/x/{crypto,sync,text}=github.com/golang/{crypto,sync,text}@<version>` in a scratch copy, install Postgres with apt, and use `puppeteer-core` with `@sparticuz/chromium` for browsers.
- Postgres stops between tool calls: start it again in the same command as the test.
- `pkill -f` can kill your own shell. Kill by pid.
- Pushing: use the GitHub MCP `push_files` tool with full file contents, then compare each commit's additions and deletions with the local diff to catch transcription mistakes. There is no git credential in the sandbox.
- Known pitfalls hit so far: duplicate element ids (the icon sprite ids are prefixed `i-` for that reason), `innerText` applies `text-transform`, headless pages can report `document.hidden`.
