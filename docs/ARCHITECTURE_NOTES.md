# ShrinkBox architecture notes (Phase 0)

Written 2026-12-24 for the Ask ShrinkBox feature. Read-only discovery: no existing file was changed.

## 1. Layout

```
manifest.json            MV3, side panel, service worker, 1 OAuth scope
background/service-worker.js   only calls sidePanel.setPanelBehavior (opens panel on icon click)
sidepanel/{index.html,app.js,styles.css}   the whole main UI, one ES module (app.js, ~660 lines)
ai/{index.html,app.js,ai.css}  "AI triage" page, opened in a new tab; also the only AI settings screen
core/auth.js             chrome.identity token get/drop/sign-out
core/gmail.js            gmail() fetch wrapper (auth, pacing, retry), listMessageIds, getMessageHeaders, getProfile
core/scanner.js          scan(), parseFrom, parseUnsubscribe
core/storage.js          loadState/saveState/mergeScan/emptyState (chrome.storage.local key "state")
core/cleaner.js          findEmailIds(email), trashIds(ids)
core/unsubscriber.js     unsubscribeOne(rec), unsubscribeMany(records, onEach, signal)
core/llm.js              Gemini + Ollama streaming, askJson (validate + 1 retry)
core/schema.js           small JSON-schema validator, TRIAGE_SCHEMA/SYSTEM, describeSender
core/util.js             DAY, sleep, fmt, timeAgo, pool
bench/{tasks.js,run.mjs,results.md}   sender-triage benchmark (16 tasks)
```

No `package.json`, no bundler, no test framework. Node 26 is installed (`node:test` is available). Git: **the folder is not a git repository** (see conflicts).

## 2. How the side panel talks to the background

It does not. The service worker only opens the panel. All Gmail, scan, AI and storage work runs inside the side panel page (comment in the worker explains: Chrome can kill a worker mid-scan). There is no `chrome.runtime.sendMessage`, no ports. Modules in `core/` are imported directly with ES imports. So the agent loop belongs in the side panel (or a module it imports), consistent with spec section 6.7.

The AI triage page (`ai/index.html`) is a separate extension page opened with `chrome.tabs.create`, reading the same `chrome.storage.local`.

## 3. Data shapes and function names

**Stored state** (`chrome.storage.local["state"]`, via `loadState()`):
```
{ senders: { [email]: SenderRecord }, lastScan: ms|null, account: string|null, removedTotal: number }
SenderRecord = { email, name, count, lastDate(ms), unsubLink, unsubMailto, oneClick,
                 status: 'active'|'unsubscribed'|'manual'|'failed',
                 // set later: unsubscribedAt, manualUrl, note, stillSending, cleaned }
```
- Senders are keyed by **email address**, not display name. `name` can be empty or shared by several addresses.
- No category, no read/starred data, no message sizes, no message ids are stored.
- Scan covers `(unsubscribe OR category:promotions OR category:forums) -in:trash -in:spam newer_than:1y`, max 3000 messages, and keeps only messages that have a `List-Unsubscribe` header. `count` is therefore "subscription-style emails in the last year (up to the cap)", not total mail from that sender.

**Gmail** (`core/gmail.js`): `gmail(path, {method, body, signal, cost})` handles token, ~180 units/s pacing, 401 refresh, 429/5xx backoff. Helpers: `getProfile`, `listMessageIds(query, max, onProgress, signal)`, `getMessageHeaders(id)` (format=metadata, fields `id,internalDate,payload/headers`, headers From/List-Unsubscribe/List-Unsubscribe-Post only; no labels, no snippet).

**Scan**: `scan({onProgress, signal})` returns an array of SenderRecord; `mergeScan(previous, scanned)` keeps statuses across rescans.

**Delete**: `findEmailIds(email)` (query `from:<email>`, up to 20,000, **every** email from that sender, not just newsletters) then `trashIds(ids)` (batchModify add `TRASH`, 1000 per call). Nothing is permanently deleted.

**Unsubscribe**: `unsubscribeOne(rec)` returns a patch (`unsubscribed` for RFC 8058 one-click via no-cors POST, `manual` with `manualUrl`, or `failed`); `unsubscribeMany(records, onEach, signal)` runs 4 at a time.

**Important coupling:** the orchestration around those calls is **inline in `sidepanel/app.js`** (`doUnsubscribe`, `doDelete`): they read `ui.selected`, update `state.senders[...]` (`count: 0, cleaned: true`, `removedTotal`), call `saveState`, show the confirm dialog and re-render. None of that is in `core/`. Phase 4 approval wiring must reimplement this state patching in new code (or we make a small refactor of `app.js`, which the spec forbids by default).

**AI check / triage**: `askJson({provider, model, apiKey, baseUrl, system, prompt, schema, onDelta, onAttempt})` in `core/llm.js` (one retry on invalid JSON); used by `aiCheck()` in `sidepanel/app.js` (inline row result, kept only in the in-memory `ui.ai` Map, **not persisted**) and by `ai/app.js`. It sends only name, address, count and days since last email.

## 4. OAuth scopes and Gmail endpoints

- Scope today: `https://www.googleapis.com/auth/gmail.modify` only. This covers read of metadata and snippets, labels (UNREAD, STARRED, SENT) and moving to Trash.
- Endpoints used today: `GET /profile`, `GET /messages?q=`, `GET /messages/{id}?format=metadata`, `POST /messages/batchModify`.
- **No scope change is needed for the five tools.** `check_engagement` and `peek_emails` need `GET /messages/{id}?format=metadata` (which returns `labelIds` and `snippet`) and `GET /messages?q=in:sent to:...`; all are covered by `gmail.modify`. I will not touch the manifest scopes.
- `generativelanguage.googleapis.com/*` is **already** in `host_permissions` (plus `localhost:11434` for Ollama). Nothing to add.

## 5. How llm.js calls Gemini today

- Plain REST with `fetch` (no SDK), streaming: `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent?alt=sse`.
- Key sent in the `x-goog-api-key` header (already compliant with spec rule 3).
- Body: `systemInstruction`, `contents` (roles user/model), `generationConfig: { temperature: 0, responseMimeType: 'application/json', responseJsonSchema: schema }`. Thought parts are filtered; usage from `usageMetadata` (thinking tokens counted as output).
- Default model `gemini-3.5-flash-lite`; `RETIRED_MODELS` maps the withdrawn `gemini-2.5-flash` to the default (`currentModel()`).
- Key and model are stored in `chrome.storage.local["aiSettings"] = { provider, model, apiKey, baseUrl }`, **plaintext, in the same object as the Ollama settings**, typed in the AI triage page (`ai/app.js`, a normal text-style input, shown in full on reload). No last-4 masking, no remove button.
- Errors: non-2xx throws `Gemini returned <status>: <message>`; no separate 401/403/429/network handling and no model-list check.
- Ollama is also supported through the same function (`provider: 'ollama'`).

## 6. Reuse map for the five tools

| Tool | Reuse | Missing |
|---|---|---|
| `find_senders` | `loadState().senders`; `DAY`, `timeAgo` | Category: not stored anywhere (only in-memory AI check). Needs a deterministic category guess or "unknown". Read rate/size not stored. |
| `check_engagement` | `gmail()`, `listMessageIds()`, `pool()` for the call pacing | New Gmail function: `getMessageMeta(id)` returning `labelIds`, `internalDate`, `snippet`, Subject. A sent-mail query (`in:sent to:<email>`) for replies. Both new small functions in a new file, existing ones untouched. |
| `peek_emails` | same as above | Subject/snippet fetch (same new function). Delimiting and truncation in new code. |
| `estimate_impact` | state counts, `lastScan` | Per-message size: `sizeEstimate` is available from the same metadata call, but is not stored, so storage freed will be "unknown" unless we sample. Emails/week = count / 52 (scan window is 1 year). |
| `queue_cleanup` | none needed (pure staging) | A staging store. Must not import `cleaner.js` or `unsubscriber.js`. |
| Approve | `unsubscribeMany`, `findEmailIds`, `trashIds`, `saveState` | The state-patching and confirmation logic lives in `sidepanel/app.js`, so it must be reimplemented in new code. |
| Gemini structured call | `streamGemini` is not exported; `askJson` is single-turn only (one `prompt`), so it cannot carry the multi-turn history the loop needs | New `callGeminiStructured({messages, schema})` (REST, non-streaming is fine) in a new file. |
| Validator | `core/schema.js` `validate` handles type/enum/min/max/items/required/additionalProperties | No `anyOf` or nullable (`type: ['string','null']`), so envelope validation needs its own small checks (the spec already plans this). |

## 7. Where an Ask tab would plug in

`sidepanel/app.js` renders by `mount(...)` per view, with `ui.tab` in `'subscribed' | 'left'`, and `tabs()` hard-codes two buttons. `viewMain()` builds the page for those two tabs only. Adding a third tab **requires a small edit to `sidepanel/app.js`** (the `tabs()` function, `viewMain()`, and an import of a new module behind `ENABLE_ASK`). Everything else can live in new files (`core/config.js`, `core/agent/*`, `sidepanel/ask.js`). A small additional CSS block can go in a new stylesheet to avoid editing `styles.css`.

## 8. Benchmark baseline

`node bench/run.mjs ollama:qwen2.5:3b ollama:llama3.2:3b --out bench/results_baseline.md` (no `GEMINI_API_KEY` in this environment, and the committed `results.md` is also Ollama-only). Scores equal the committed `results.md`: qwen2.5:3b 31%, llama3.2:3b 69%, 100% valid JSON, same tokens and same misses. Only latency differs (machine noise). `results.md` was not overwritten. The Gemini default model (`gemini-3.5-flash-lite`) has no baseline row.
