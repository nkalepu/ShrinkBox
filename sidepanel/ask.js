// The Ask tab. One persistent panel element, so the live feed survives the main view re-rendering.
// Runs in the side panel (like all other Gmail work), never in a page script.
import { getApiKey, getPublicSettings } from '../core/ask-settings.js';
import { callGeminiStructured, validateModel, AskError } from '../core/agent/gemini.js';
import { runAgent } from '../core/agent/loop.js';
import { makeRealDeps } from '../core/agent/deps.js';
import { createSession } from '../core/agent/session.js';
import { redact } from '../core/agent/redact.js';

const EXAMPLES = ['Free up space but keep banks and travel', 'Find subscriptions I never read', 'Which quiet senders from the last 6 months can go?'];

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

let root = null;
const ui = { running: false, controller: null, lastResult: null, goal: '' };
const els = {};

function ensureStyles() {
  if (document.getElementById('ask-styles')) return;
  document.head.append(h('link', { id: 'ask-styles', rel: 'stylesheet', href: new URL('./ask.css', import.meta.url).href }));
}

export function askPanel() {
  if (root) return root;
  ensureStyles();
  els.goal = h('textarea', { class: 'ask-goal', rows: '2', placeholder: 'What should I do with your subscriptions?', 'aria-label': 'Your goal' });
  els.go = h('button', { class: 'btn btn-primary', onClick: start }, 'Ask');
  els.stop = h('button', { class: 'btn', onClick: () => ui.controller?.abort(), hidden: true }, 'Stop');
  els.notice = h('div', { class: 'ask-notice', role: 'status', 'aria-live': 'polite' });
  els.feed = h('ol', { class: 'ask-feed', 'aria-live': 'polite' });
  els.plan = h('div', { class: 'ask-plan' });
  root = h(
    'section',
    { class: 'ask' },
    h('div', { class: 'ask-top' }, h('p', { class: 'ask-lede' }, 'Tell me what you want in plain words. I look through your scanned subscriptions and suggest a plan. Nothing is changed until you approve.')),
    els.goal,
    h('div', { class: 'ask-chips' }, EXAMPLES.map((t) => h('button', { class: 'chip chip-btn', onClick: () => { els.goal.value = t; els.goal.focus(); } }, t))),
    h('div', { class: 'ask-actions' }, els.go, els.stop, h('button', { class: 'link', onClick: () => chrome.tabs.create({ url: chrome.runtime.getURL('ask/index.html') }) }, 'Key and model settings')),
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
  if (e.type === 'say') ui.current = addStep(e.text);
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
  if (e.type === 'plan') renderPlan(e.plan);
}

function list(title, items, cls) {
  if (!items.length) return null;
  return h('div', { class: `plan-group ${cls}` }, h('h3', null, `${title} (${items.length})`), h('ul', null, items.map((i) => h('li', null, h('strong', null, i.sender), ' ', i.reason))));
}

// Read-only for now: the approval card and buttons arrive in the next phase.
function renderPlan(plan) {
  els.plan.replaceChildren(
    h('h2', null, 'My plan'),
    h('p', null, plan.summary),
    list('Unsubscribe and delete', plan.delete, 'del'),
    list('Keep', plan.keep, 'keep'),
    list('Not sure', plan.unsure, 'unsure')
  );
}

async function start() {
  if (ui.running) return;
  const goal = els.goal.value.trim();
  if (!goal) return notice('Type what you would like to do first, or tap an example.', 'bad');
  const apiKey = await getApiKey();
  if (!apiKey) return notice('Add your Gemini API key first, using "Key and model settings" below.', 'bad');

  ui.running = true;
  ui.controller = new AbortController();
  els.feed.replaceChildren();
  els.plan.replaceChildren();
  notice('');
  els.go.disabled = true;
  els.stop.hidden = false;
  const { signal } = ui.controller;

  try {
    const { model } = await getPublicSettings();
    const m = await validateModel({ apiKey, model, signal });
    if (!m.ok) return notice(m.message, 'bad');
    addStep(`Looking through your subscriptions…`);
    const result = await runAgent({
      goal,
      model,
      deps: makeRealDeps({ signal }),
      session: createSession(),
      signal,
      onEvent,
      callModel: ({ system, messages, schema }) => callGeminiStructured({ apiKey, model, system, messages, schema, signal }),
    });
    ui.lastResult = result;
    if (result.status !== 'plan') notice(redact(result.message, apiKey), result.status === 'stopped' ? '' : 'bad');
  } catch (err) {
    notice(err instanceof AskError ? err.message : redact(`Something went wrong: ${err.message}`, apiKey), 'bad');
  } finally {
    ui.running = false;
    els.go.disabled = false;
    els.stop.hidden = true;
  }
}
