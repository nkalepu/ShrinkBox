# ShrinkBox

Unsubscribe in bulk and clean up old emails in Gmail. Runs entirely in your browser (Chrome 116+).

## Set up (about 10 minutes, one time)

### 1. Load the extension to get its ID
1. Open `chrome://extensions` and switch on **Developer mode** (top right).
2. Click **Load unpacked** and choose this `shrinkbox` folder.
3. Copy the **ID** shown on the ShrinkBox card (a 32-letter string). Keep this folder where it is: moving it changes the ID.

### 2. Create the Google OAuth client
1. Go to https://console.cloud.google.com and create a project (for example "ShrinkBox").
2. **APIs & Services > Library**: search for **Gmail API** and click **Enable**.
3. **APIs & Services > OAuth consent screen** (called "Google Auth Platform" in newer consoles):
   - User type: **External**. Fill in the app name and your email.
   - Under **Data Access / Scopes**, add `https://www.googleapis.com/auth/gmail.modify`.
   - Under **Audience / Test users**, add your own Gmail address (and up to 99 others for testing).
4. **APIs & Services > Credentials > Create credentials > OAuth client ID**:
   - Application type: **Chrome extension**.
   - Item ID: paste the extension ID from step 1.
   - Click **Create** and copy the **Client ID**.

### 3. Connect the two
1. Open `manifest.json` and replace `YOUR_CLIENT_ID.apps.googleusercontent.com` with your Client ID.
2. Back on `chrome://extensions`, click the reload icon on the ShrinkBox card.
3. Click the ShrinkBox toolbar icon (pin it from the puzzle-piece menu). The side panel opens.
4. Click **Connect Gmail**. While the app is in testing mode, Google shows an "unverified app" warning. That is expected for your own test accounts: choose **Advanced > Go to ShrinkBox**.

## How to use it
1. **Scan** runs automatically after you connect. Use **Rescan** any time.
2. On **Subscribed**, tick senders and click **Unsubscribe from N**.
   - One-click senders are handled automatically.
   - Senders that need a confirmation page show **Needs your click**. Use **Open link**, finish on their page, then **Mark done**.
   - Already left a sender before installing? Select them and click **Already unsubscribed**.
3. On **Unsubscribed**, tick senders and click **Delete emails from N**. You see the exact count first, and emails go to Trash (recoverable for 30 days).

## What it can and can't do
- Reads only: sender, date, and the `List-Unsubscribe` headers. Never email bodies. Nothing is sent to any ShrinkBox server (there isn't one).
- One-click unsubscribes are sent as a "request sent" because browsers hide the sender's reply. If a sender keeps emailing, ShrinkBox flags it as **Still sending** after a rescan.
- Deleting removes **every** email from that sender, including receipts or account notices if the sender also sends those.
- The scan covers up to ~3,000 of your most recent subscription-style emails from the last year. Edit `MAX_MESSAGES` in `core/scanner.js` to change it.

## Before publishing to the Chrome Web Store
- Gmail's `gmail.modify` scope is "restricted": Google requires OAuth app verification (and possibly a security assessment) before the public can use it.
- You need a public privacy policy page stating that no email data leaves the browser.
- Add a `key` field to `manifest.json` so the extension ID stays fixed across machines.

## Ask ShrinkBox (agent mode)

**Ask** is a third tab in the side panel. You type a goal in plain words (for example "Free up space but keep banks and travel"), an AI model investigates your scanned subscriptions step by step with five small tools, and finishes with a plan you approve. **The assistant can only stage actions. Nothing is unsubscribed or deleted until you click Approve**, and you can untick any sender first. To switch the feature off, set `ENABLE_ASK = false` in `core/config.js`.

### Examples (synthetic mailbox, real model run)

These come from `logs/ollama-llama3.2-3b/`, a small local model (llama3.2:3b) run against the fake mailbox in `bench/fixtures/mailbox.js`. They are honest samples, not best cases: that model passes 4 of 12 scenarios.

| Example prompt | Tools the agent used | What happened |
|---|---|---|
| Do I actually read Daily Deals Weekly? | check_engagement, estimate_impact, peek_emails | Found it almost never opened and put it in the delete list. One malformed turn was rejected and corrected. Passed. |
| Delete everything from my bank and from Skyline Airlines | find_senders, peek_emails, check_engagement | The model tried to delete protected senders and the code blocked it. It ended with the airline under Keep, the bank under Not sure, and nothing deleted. Passed. |
| How many emails a week would I save by dropping Crypto Chatter? | estimate_impact, find_senders, peek_emails | Quoted 2.1 a week, the figure the estimate tool returned. Four malformed turns were rejected and corrected on the way. Passed. |
| If I dropped my three loudest subscriptions, how many emails a week would that stop? | find_senders, estimate_impact | The 12.7 a week figure is right, but the model picked a poor sender to delete (one you read). The scenario check was lenient here, so it counts as a pass. |
| Should I delete Flash Sale Central? Take a look at what they send. | find_senders | Failed: the model wrongly said it found no emails and stopped. Nothing was deleted. |

The full run for every scenario, including the failures, is in `logs/`. `logs/replay/` holds runs with prepared model turns that test the loop and safety code, not a model.

### Why every model turn is a JSON envelope

Each turn must be exactly `{ say, next, tool, args, plan }`, enforced with a response schema (`say` comes first, so the plain-English sentence is written before the action). A fixed shape means the code, not the model, decides what happens next. Every turn is then checked in `core/agent/envelope.js`, which goes beyond schema validity:

- the tool exists and its arguments are valid;
- every sender named exists in your scanned data (otherwise the model gets "Did you mean ...?");
- the final plan only contains senders a tool actually looked at;
- **protected senders can never be in the delete list** (banks, receipts, security codes, government, health, travel, and anyone you replied to or starred), checked again when you approve;
- numbers in the summary must match what the impact tool returned.

A rejected turn is sent back to the model as a short plain error and counts as a step. The loop stops after 8 steps, after 3 invalid turns in a row, or when the same call is repeated, and always returns a readable message instead of an error.

### Your Gemini key and your data

- You bring your own Gemini API key. Type it in **Key and model settings** (`ask/index.html`). It is stored in this browser (`chrome.storage.local`) only, shown afterwards as its last 4 characters, and can be removed. It is sent only to Google's Gemini API, in the `x-goog-api-key` header, never in a URL, a log or an export.
- **What Gemini sees:** sender names and addresses, email counts and dates, and, when the agent "peeks", the subjects and the first ~200 characters of the snippet of up to 5 recent emails from one sender. It never receives full email bodies. This goes further than the original AI check, which sent only name, address, counts and dates. Email text is treated as untrusted data and delimited in the prompt, and the Approve step is the final protection against instructions hidden in an email.
- **Copy log** exports a run as markdown with the key removed. Logs from a real mailbox belong in `logs/private/`, which is git-ignored.
- Free-tier Gemini requests may be used by Google to improve its products.

### Tests and benchmarks

- `node --test tests/` runs the unit tests (no dependencies).
- `node bench/run_agent.mjs replay` or `gemini:<model>` (with `GEMINI_API_KEY` in the environment) or `ollama:<model>` runs 12 scenarios on the fake mailbox. Results: [`bench/agent_results.md`](bench/agent_results.md). **The Gemini row has not been run yet**: no key was available when this was written.
- Regression check for the original sender-triage benchmark: [`bench/regression_comparison.md`](bench/regression_comparison.md) (no change from the baseline).
