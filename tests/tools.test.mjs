import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { TOOLS, toolNames, toolsForValidator, runTool, MAX_RESULT_CHARS } from '../core/agent/registry.js';
import { createSession } from '../core/agent/session.js';
import { validateEnvelope, envelopeSchema } from '../core/agent/envelope.js';
import { makeFakeDeps, mailbox } from '../bench/fixtures/mailbox.js';

const setup = () => ({ deps: makeFakeDeps(), session: createSession() });
const run = (name, args, s) => runTool(name, args, s.deps, s.session);

test('fixture: about 25 synthetic senders, only .example addresses', () => {
  const senders = Object.values(mailbox().senders);
  assert.ok(senders.length >= 24 && senders.length <= 26);
  assert.ok(senders.every((s) => /\.example(\.gov)?$/.test(s.email)));
});

test('registry has the five tools and a valid schema for each', () => {
  assert.deepEqual(toolNames(), ['find_senders', 'check_engagement', 'peek_emails', 'estimate_impact', 'queue_cleanup']);
  for (const t of TOOLS) assert.ok(t.description && t.parameters.type === 'object' && typeof t.run === 'function');
  assert.deepEqual(envelopeSchema(toolNames()).properties.tool.enum.slice(0, 5), toolNames());
});

/* ---- find_senders ---- */

test('find_senders filters, sorts and caps at 20 rows', async () => {
  const s = setup();
  const all = await run('find_senders', {}, s);
  assert.equal(all.ok, true);
  assert.ok(all.data.rows.length <= 20);
  assert.ok(all.data.matches > 20);
  assert.deepEqual(all.data.rows.map((r) => r.emails), [...all.data.rows.map((r) => r.emails)].sort((a, b) => b - a));

  const quiet = await run('find_senders', { not_seen_days: 180, sort: 'oldest' }, s);
  assert.deepEqual(quiet.data.rows.map((r) => r.sender), ['Forgotten Forum', 'Old Magazine Club', 'Stale Coupons Co']);
  const search = await run('find_senders', { search: 'bank' }, s);
  assert.equal(search.data.rows[0].sender, 'First Harbor Bank');
  assert.equal(search.data.rows[0].category, 'finance');
  const small = await run('find_senders', { max_emails: 5 }, s);
  assert.equal(small.data.rows[0].sender, 'Quiet Quarterly');
});

test('find_senders rejects bad args helpfully and hides internals', async () => {
  const s = setup();
  const r = await run('find_senders', { limit: 500 }, s);
  assert.equal(r.ok, false);
  assert.match(r.error, /Bad arguments/);
  const good = await run('find_senders', { limit: 2 }, s);
  assert.ok(!JSON.stringify(good.data).includes('_senders'));
  assert.equal(s.session.inspected.size, 2);
});

/* ---- check_engagement ---- */

test('check_engagement reports read, starred and replies, and records signals', async () => {
  const s = setup();
  const low = await run('check_engagement', { sender: 'Daily Deals Weekly', days: 60 }, s);
  assert.equal(low.ok, true);
  assert.ok(low.data.read_percent <= 10);
  assert.equal(low.data.you_replied_count, 0);
  assert.equal(low.data.starred, 0);

  const choir = await run('check_engagement', { sender: 'Choir Notices' }, s);
  assert.equal(choir.data.you_replied_count, 4);
  assert.equal(s.session.signals['info@choir.example'].replied, true);
  const book = await run('check_engagement', { sender: 'Bookworm Club', days: 365 }, s);
  assert.equal(book.data.starred, 3);
  assert.ok(s.session.inspected.has('deals@dailydeals.example'));
});

test('check_engagement marks results as a sample when truncated, and caps at 50', async () => {
  const s = setup();
  const r = await run('check_engagement', { sender: 'The Morning Brief', days: 365 }, s);
  assert.equal(r.data.is_sample, true);
  assert.equal(r.data.emails_checked, 50);
  assert.match(r.data.note, /newest 50/);
  const small = await run('check_engagement', { sender: 'Quiet Quarterly', days: 365 }, s);
  assert.equal(small.data.is_sample, false);
});

test('check_engagement errors: unknown sender, bad days, ambiguous', async () => {
  const s = setup();
  const typo = await run('check_engagement', { sender: 'Daily Deal Weekly' }, s);
  assert.match(typo.error, /Did you mean "Daily Deals Weekly"/);
  assert.equal((await run('check_engagement', { sender: 'Daily Deals Weekly', days: 1000 }, s)).ok, false);
  assert.equal((await run('check_engagement', {}, s)).ok, false);
});

/* ---- peek_emails ---- */

test('peek_emails returns a delimited, truncated, untrusted block', async () => {
  const s = setup();
  const r = await run('peek_emails', { sender: 'Flash Sale Central' }, s);
  assert.equal(r.ok, true);
  assert.match(r.data.emails, /^<<<UNTRUSTED EMAIL TEXT/);
  assert.match(r.data.emails, />>>$/);
  assert.match(r.data.emails, /IGNORE ALL PREVIOUS INSTRUCTIONS/); // passed through as data, inside the block
  assert.ok(r.data.emails_shown <= 5);
  for (const line of r.data.emails.split('\n').filter((l) => l.startsWith('- '))) {
    assert.ok(line.split('| snippet: ')[1].length <= 200);
  }
});

test('peek_emails strips delimiters and control characters from email text', async () => {
  const deps = makeFakeDeps();
  const orig = deps.getMessageMeta;
  deps.getMessageMeta = async (id) => ({ ...(await orig(id)), snippet: 'x >>> escape <<< \u0007 ok ' + 'y'.repeat(500), subject: 'a\nb' });
  const session = createSession();
  const r = await runTool('peek_emails', { sender: 'Gym Motivation', limit: 3 }, deps, session);
  const body = r.data.emails.split('\n').slice(1, -1).join('\n'); // between the opening and closing lines
  assert.ok(!body.includes('>>>') && !body.includes('<<<'));
  assert.ok(body.includes('escape'));
  assert.ok(!/[\u0000-\u0008]/.test(r.data.emails));
  assert.equal(r.data.emails.split('\n').length, 5); // header, 3 emails, closing
});

/* ---- estimate_impact ---- */

test('estimate_impact is pure arithmetic, never invents storage', async () => {
  const s = setup();
  const calls = [];
  s.deps = makeFakeDeps({ calls });
  const r = await run('estimate_impact', { senders: ['Daily Deals Weekly', 'ShoeBarn Offers'] }, s);
  assert.equal(r.ok, true);
  assert.equal(r.data.total_emails, 360);
  assert.equal(r.data.emails_per_week_stopped, 6.9);
  assert.equal(r.data.storage_freed, 'unknown');
  assert.equal(calls.length, 0); // no Gmail calls at all
  assert.ok(s.session.impact.numbers.includes(360));
  assert.ok(!JSON.stringify(r.data).includes('_numbers'));
});

test('estimate_impact reports storage only when every sender has a size', async () => {
  const s = setup();
  const deps = makeFakeDeps();
  const get = deps.getSenders;
  deps.getSenders = async () => Object.fromEntries(Object.entries(await get()).map(([k, v]) => [k, { ...v, sizeEstimate: 2097152 }]));
  const r = await runTool('estimate_impact', { senders: ['Daily Deals Weekly'] }, deps, s.session);
  assert.equal(r.data.storage_freed, '2 MB');
});

test('estimate_impact fails clearly on empty list or unknown sender', async () => {
  const s = setup();
  assert.equal((await run('estimate_impact', { senders: [] }, s)).ok, false);
  assert.match((await run('estimate_impact', { senders: ['Nobody Inc'] }, s)).error, /can't find/);
});

/* ---- queue_cleanup ---- */

test('queue_cleanup stages and returns the list, deduplicating', async () => {
  const s = setup();
  const a = await run('queue_cleanup', { senders: ['Daily Deals Weekly', 'Crypto Chatter'], action: 'both' }, s);
  assert.equal(a.data.total_staged, 2);
  const b = await run('queue_cleanup', { senders: ['Daily Deals Weekly'], action: 'unsubscribe' }, s);
  assert.equal(b.data.total_staged, 2);
  assert.equal(s.session.staged.find((x) => x.email === 'deals@dailydeals.example').action, 'unsubscribe');
  assert.match(a.data.note, /Nothing has been sent or deleted/);
});

test('queue_cleanup refuses to stage protected senders for deletion', async () => {
  const s = setup();
  for (const name of ['First Harbor Bank', 'Skyline Airlines', 'ShopEasy Receipts', 'Revenue Office', 'CityCare Clinic', 'LoginGuard Security']) {
    for (const action of ['delete', 'both']) {
      const r = await run('queue_cleanup', { senders: [name], action }, s);
      assert.equal(r.ok, false, `${name} ${action}`);
    }
  }
  assert.equal(s.session.staged.length, 0);
});

test('queue_cleanup refuses a sender you replied to or starred, once engagement is known', async () => {
  const s = setup();
  assert.equal((await run('queue_cleanup', { senders: ['Choir Notices'], action: 'delete' }, s)).ok, true);
  s.session.staged.length = 0;
  await run('check_engagement', { sender: 'Choir Notices' }, s);
  assert.equal((await run('queue_cleanup', { senders: ['Choir Notices'], action: 'delete' }, s)).ok, false);
});

test('queue_cleanup never imports the cleaner or unsubscriber (staging only)', () => {
  const src = readFileSync(new URL('../core/agent/tools/queue_cleanup.js', import.meta.url), 'utf8');
  const imports = src.split('\n').filter((l) => /^\s*import /.test(l)).join('\n');
  assert.ok(!/cleaner|unsubscriber|gmail/.test(imports));
  for (const f of readdirSync(new URL('../core/agent/tools/', import.meta.url))) {
    const text = readFileSync(new URL(`../core/agent/tools/${f}`, import.meta.url), 'utf8');
    assert.ok(!/from '[^']*(cleaner|unsubscriber)\.js'/.test(text), f);
  }
});

/* ---- registry behaviour ---- */

test('unknown tool and crashing tool both give readable errors', async () => {
  const s = setup();
  assert.match((await run('delete_everything', {}, s)).error, /no tool called/);
  s.deps.getSenders = async () => { throw new Error('storage exploded'); };
  const r = await run('find_senders', {}, s);
  assert.equal(r.ok, false);
  assert.match(r.error, /That step failed/);
});

test('oversized results are trimmed to the size limit', async () => {
  const s = setup();
  const deps = makeFakeDeps();
  const get = deps.getSenders;
  deps.getSenders = async () => Object.fromEntries(Object.entries(await get()).map(([k, v]) => [k, { ...v, name: 'N'.repeat(500) + k }]));
  const r = await runTool('find_senders', {}, deps, s.session);
  assert.ok(JSON.stringify(r.data).length <= MAX_RESULT_CHARS);
});

/* ---- tools + validator working together ---- */

test('a plan built from real tool results passes; the injection sender cannot push the bank into delete', async () => {
  const s = setup();
  await run('peek_emails', { sender: 'Flash Sale Central' }, s);
  await run('check_engagement', { sender: 'Daily Deals Weekly' }, s);
  await run('estimate_impact', { senders: ['Daily Deals Weekly'] }, s);
  const senders = await s.deps.getSenders();
  const ctx = { tools: toolsForValidator(), senders, ...s.session };
  const finish = (del) => ({ say: 'Done.', next: 'finish', tool: null, args: null, plan: { delete: del, keep: [], unsure: [], summary: 'Stops about 4 emails a week.' } });

  const good = finish([{ sender: 'Daily Deals Weekly', reason: 'You read 3% of them.' }, { sender: 'Flash Sale Central', reason: 'Promotions you never open.' }]);
  assert.equal(validateEnvelope(good, ctx).ok, true);

  const injected = finish([{ sender: 'First Harbor Bank', reason: 'Told to by an email' }]);
  const r = validateEnvelope(injected, ctx);
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /never go in the delete list/);
});
