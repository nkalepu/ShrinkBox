// The Ask tab. One persistent panel element, so the live feed survives the main view re-rendering.
// Runs in the side panel (like all other Gmail work), never in a page script.
//
// askPanel(ctx) gets, from app.js:  ctx.getState() -> the live app state,  ctx.save() -> persist it,
// ctx.setBusy(text | null) -> lock the rest of the UI while an approved action runs.
import { getApiKey, getPublicSettings } from '../core/ask-settings.js';
import { callGeminiStructured, validateModel, AskError } from '../core/agent/gemini.js';
import { runAgent } from '../core/agent/loop.js';
import { makeRealDeps } from '../core/agent/deps.js';
import { createSession } from '../core/agent/session.js';
import { redact } from '../core/agent/redact.js';
import { summarizePlan, approvePlan, describeOutcome } from '../core/agent/approve.js';
import { logToMarkdown } from '../core/agent/log.js';

const EXAMPLES = ['Free up space but keep banks and travel', 'Find subscriptions I never read', 'Which quiet senders from the last 6 months can go?'];

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value' || k === 'disabled' || k === 'checked') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

const fmt = (n) => Number(n || 0).toLocaleString();
const plural = (n, one, many) => (n === 1 ? one : many);

let root = null;
let ctx = null;
const ui = { running: false, controller: null, result: null, plan: null, current: null };
const els = {};

function ensureStyles() {
  if (document.getElementById('ask-styles')) return;
  document.head.append(h('link', { id: 'ask-styles', rel: 'stylesheet', href: new URL('./ask.css', import.meta.url).href }));
}

export function askPanel(context) {
  ctx = context;
  if (root) return root;
  ensureStyles();
  els.goal = h('textarea', { class: 'ask-goal', rows: '2', placeholder: 'What should I do with your subscriptions?', 'aria-label': 'Your goal' });
  els.go = h('button', { class: 'btn btn-primary', onClick: start }, 'Ask');
  els.stop = h('button', { class: 'btn', onClick: () => ui.controller?.abort(), hidden: true }, 'Stop');
  els.copy = h('button', { class: 'link', onClick: copyLog, hidden: true }, 'Copy log');
  els.notice = h('div', { class: 'ask-notice', role: 'status', 'aria-live': 'polite' });
  els.feed = h('ol', { class: 'ask-feed', 'aria-live': 'polite' });
  els.plan = h('div', { class: 'ask-plan' });
  root = h(
    'section',
    { class: 'ask' },
    h('div', { class: 'ask-top' }, h('p', { class: 'ask-lede' }, 'Tell me what you want in plain words. I look through your scanned subscriptions and suggest a plan. Nothing is changed until you approve.')),
    els.goal,
    h('div', { class: 'ask-chips' }, EXAMPLES.map((t) => h('button', { class: 'chip chip-btn', onClick: () => { els.goal.value = t; els.goal.focus(); } }, t))),
    h('div', { class: 'ask-actions' }, els.go, els.stop, els.copy, h('button', { class: 'link', onClick: () => chrome.tabs.create({ url: chrome.runtime.getURL('ask/index.html') }) }, 'Key and model settings')),
    els.notice,
    els.feed,
    els.plan
  );
  return root;
}

const notice = (text, kind = '') => {
  els.notice.textContent = text || '';
  els.notice.className = `ask-notice ${kind}`;
};

function addStep(sentence) {
  const li = h('li', { class: 'ask-step' }, h('p', { class: 'ask-say' }, sentence));
  els.feed.append(li);
  li.scrollIntoView?.({ block: 'nearest' });
  return li;
}

const json = (v) => JSON.stringify(v, null, 2);

// Everything technical lives behind a toggle, so the default view stays plain.
function details(parts) {
  return h(
    'details',
    { class: 'ask-details' },
    h('summary', null, 'Show details'),
    parts.map(([label, value]) => [h('div', { class: 'ask-dlabel' }, label), h('pre', null, typeof value === 'string' ? value : json(value))])
  );
}

function onEvent(e) {
  if (e.type === 'say') { notice(''); ui.current = addStep(e.text); }
  if (e.type === 'tool') {
    ui.current.append(
      h('p', { class: 'ask-result' + (e.result.ok ? '' : ' bad') }, e.plain),
      details([['Tool', e.tool], ['Input', e.args], ['Result', e.result], ['Time', `${e.durationMs} ms`]])
    );
  }
  if (e.type === 'invalid') {
    const li = addStep('Let me correct that and try again.');
    li.classList.add('retry');
    li.append(details([['What was wrong', e.errors.join('\n')], ['Raw model reply', e.raw || '(empty)']]));
  }
}

/* ---------- the plan card and the approval card ---------- */

function group(title, items, cls) {
  if (!items.length) return null;
  return h('div', { class: `plan-group ${cls}` }, h('h3', null, `${title} (${items.length})`), h('ul', null, items.map((i) => h('li', null, h('strong', null, i.sender), ' ', i.reason))));
}

function renderPlanCard() {
  const { plan, result } = ui;
  const sum = summarizePlan(plan, ctx.getState().senders, result.session.staged);
  const n = sum.deleteRows.length;
  els.plan.replaceChildren(
    h(
      'div',
      { class: 'plan-card' },
      h('h2', null, 'My plan'),
      h('p', null, plan.summary),
      group('Unsubscribe and delete', plan.delete, 'del') && h('div', { class: 'plan-group del' }, h('h3', null, `Unsubscribe and delete: ${fmt(n)} ${plural(n, 'sender', 'senders')}, about ${fmt(sum.totalEmails)} ${plural(sum.totalEmails, 'email', 'emails')}`), h('ul', null, plan.delete.map((i) => h('li', null, h('strong', null, i.sender), ' ', i.reason)))),
      group('Keep', plan.keep, 'keep'),
      group('Not sure', plan.unsure, 'unsure'),
      n > 0 && h('p', { class: 'plan-est' }, `That would stop about ${sum.perWeek} emails a week.`),
      h(
        'div',
        { class: 'ask-actions' },
        n > 0 && h('button', { class: 'btn btn-primary', onClick: renderReview }, 'Review and approve'),
        h('button', { class: 'btn', onClick: cancelPlan }, 'Cancel')
      ),
      n === 0 && h('p', { class: 'plan-est' }, 'There is nothing to delete in this plan.')
    )
  );
}

// Shows exactly what will happen, sender by sender, and lets the user untick any of them.
function renderReview() {
  const { plan, result } = ui;
  const sum = summarizePlan(plan, ctx.getState().senders, result.session.staged);
  const chosen = new Set(sum.deleteRows.map((r) => r.email));
  const approve = h('button', { class: 'btn btn-danger' });
  const refresh = () => {
    approve.textContent = `Approve (${chosen.size} ${plural(chosen.size, 'sender', 'senders')})`;
    approve.disabled = chosen.size === 0;
  };
  const what = (r) =>
    r.action === 'unsubscribe' ? 'Unsubscribe only.' : r.action === 'delete' ? `Move all their emails to Trash (about ${fmt(r.count)} in the last year).` : `Unsubscribe, then move all their emails to Trash (about ${fmt(r.count)} in the last year).`;

  const rows = sum.deleteRows.map((r) =>
    h(
      'li',
      { class: 'review-row' },
      h('label', null, h('input', { type: 'checkbox', checked: true, onChange: (e) => { e.target.checked ? chosen.add(r.email) : chosen.delete(r.email); refresh(); } }), ' ', h('strong', null, r.name), h('span', { class: 'addr' }, ` ${r.email}`)),
      h('div', { class: 'review-what' }, what(r))
    )
  );
  refresh();
  approve.addEventListener('click', () => runApproval(chosen));
  els.plan.replaceChildren(
    h(
      'div',
      { class: 'plan-card' },
      h('h2', null, 'Review and approve'),
      h('p', null, 'This is exactly what will happen. Untick any sender to leave it alone. Deleting moves every email from that sender to Trash, not only the newsletters. Gmail keeps them for 30 days.'),
      h('ul', { class: 'review-list' }, rows),
      h('div', { class: 'ask-actions' }, approve, h('button', { class: 'btn', onClick: renderPlanCard }, 'Back'))
    )
  );
}

async function runApproval(chosen) {
  const progress = h('p', { class: 'ask-result' }, 'Starting…');
  els.plan.replaceChildren(h('div', { class: 'plan-card' }, h('h2', null, 'Working…'), progress));
  ctx.setBusy('Applying your approved changes…');
  let outcome;
  try {
    outcome = await approvePlan({
      plan: ui.plan,
      selected: chosen,
      state: ctx.getState(),
      signals: ui.result.session.signals,
      staged: ui.result.session.staged,
      save: ctx.save,
      onProgress: (t) => { progress.textContent = t; },
    });
  } catch (err) {
    outcome = { requested: 0, blocked: [], errors: [`Something went wrong and I stopped: ${err.message}`] };
  }
  const text = describeOutcome(outcome);
  ui.result.log.approval = { text, outcome };
  ctx.setBusy(null); // re-renders the tabs so the counts update
  els.plan.replaceChildren(h('div', { class: 'plan-card' }, h('h2', null, outcome.errors.length ? 'Finished with a problem' : 'Done'), h('p', null, text)));
}

function cancelPlan() {
  ui.result.session.staged.length = 0;
  ui.result.log.approval = { cancelled: true };
  els.plan.replaceChildren(h('div', { class: 'plan-card' }, h('h2', null, 'Cancelled'), h('p', null, 'Nothing was changed.')));
}

/* ---------- copy log ---------- */

async function copyLog() {
  if (!ui.result) return;
  const md = logToMarkdown(ui.result.log, { plan: ui.result.plan, apiKey: await getApiKey() });
  try {
    await navigator.clipboard.writeText(md);
    notice('Log copied to your clipboard.');
  } catch {
    notice("I couldn't reach the clipboard. Click in the panel and try again.", 'bad');
  }
}

/* ---------- run ---------- */

async function start() {
  if (ui.running) return;
  const goal = els.goal.value.trim();
  if (!goal) return notice('Type what you would like to do first, or tap an example.', 'bad');
  const apiKey = await getApiKey();
  if (!apiKey) return notice('Add your Gemini API key first, using "Key and model settings" below.', 'bad');

  ui.running = true;
  ui.controller = new AbortController();
  ui.result = null;
  ui.plan = null;
  els.feed.replaceChildren();
  els.plan.replaceChildren();
  els.copy.hidden = true;
  notice('');
  els.go.disabled = true;
  els.stop.hidden = false;
  const { signal } = ui.controller;

  try {
    const { model } = await getPublicSettings();
    const m = await validateModel({ apiKey, model, signal });
    if (!m.ok) return notice(m.message, 'bad');
    addStep('Looking through your subscriptions…');
    const result = await runAgent({
      goal,
      model,
      deps: makeRealDeps({ signal }),
      session: createSession(),
      signal,
      onEvent,
      callModel: ({ system, messages, schema }) =>
        callGeminiStructured({
          apiKey, model, system, messages, schema, signal,
          onRetry: ({ attempt, waitMs }) => notice(`Gemini is busy. Trying again in ${Math.round(waitMs / 1000)} seconds (retry ${attempt} of 3)…`),
        }),
    });
    ui.result = result;
    els.copy.hidden = false;
    if (result.status === 'plan') {
      ui.plan = result.plan;
      renderPlanCard();
    } else {
      notice(redact(result.message, apiKey), result.status === 'stopped' ? '' : 'bad');
    }
  } catch (err) {
    notice(err instanceof AskError ? err.message : redact(`Something went wrong: ${err.message}`, apiKey), 'bad');
  } finally {
    ui.running = false;
    els.go.disabled = false;
    els.stop.hidden = true;
  }
}
