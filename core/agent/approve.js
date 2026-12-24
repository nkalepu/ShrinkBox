// Approval: the ONLY place in the agent code that may call the existing unsubscriber and cleaner,
// and only from the Approve button. Protected senders are blocked here again, even if the plan
// somehow contains them. State patching mirrors what sidepanel/app.js does for manual actions.
import { unsubscribeMany } from '../unsubscriber.js';
import { findEmailIds, trashIds } from '../cleaner.js';
import { resolveSender, sanitizePlan } from './envelope.js';

const WEEKS = 52; // the scan covers one year
const round1 = (n) => Math.round(n * 10) / 10;

// Turns a plan into rows the approval card can show, using the scanned data.
export function summarizePlan(plan, senders, staged = []) {
  const deleteRows = [];
  for (const item of plan.delete) {
    const r = resolveSender(item.sender, senders);
    if (!r.email) continue;
    const rec = senders[r.email];
    deleteRows.push({
      email: rec.email,
      name: rec.name || rec.email,
      count: rec.count || 0,
      reason: item.reason,
      action: staged.find((s) => s.email === rec.email)?.action || 'both',
    });
  }
  const totalEmails = deleteRows.reduce((t, r) => t + r.count, 0);
  return { deleteRows, totalEmails, perWeek: round1(totalEmails / WEEKS) };
}

// Runs the approved actions for the senders the user left ticked.
//   selected: Set of sender emails. state: the live app state ({ senders, removedTotal }), patched in place.
//   actions: injectable for tests. Returns a plain outcome object and never throws.
export async function approvePlan({ plan, selected, state, signals = {}, staged = [], save, onProgress, signal, actions = { unsubscribeMany, findEmailIds, trashIds } }) {
  const out = { requested: 0, unsubscribed: 0, manual: 0, failed: 0, trashed: 0, blocked: [], errors: [] };

  const safe = sanitizePlan(plan, { senders: state.senders, signals });
  const safeEmails = new Set(summarizePlan(safe, state.senders).deleteRows.map((r) => r.email));
  for (const item of plan.delete) {
    const email = resolveSender(item.sender, state.senders).email;
    if (email && selected.has(email) && !safeEmails.has(email)) out.blocked.push(item.sender);
  }
  const rows = summarizePlan(safe, state.senders, staged).deleteRows.filter((r) => selected.has(r.email) && state.senders[r.email]);
  out.requested = rows.length;
  if (!rows.length) return out;

  const toUnsub = rows.filter((r) => r.action !== 'delete');
  if (toUnsub.length) {
    let done = 0;
    try {
      await actions.unsubscribeMany(
        toUnsub.map((r) => state.senders[r.email]),
        (rec, patch) => {
          if (state.senders[rec.email]) Object.assign(state.senders[rec.email], patch);
          out[patch.status === 'unsubscribed' ? 'unsubscribed' : patch.status === 'manual' ? 'manual' : 'failed']++;
          onProgress?.(`Unsubscribing ${++done} of ${toUnsub.length}…`);
        },
        signal
      );
    } catch (err) {
      out.errors.push(`Unsubscribing stopped early: ${err.message}`);
    }
    await save?.();
  }

  const toDelete = rows.filter((r) => r.action !== 'unsubscribe');
  if (toDelete.length) {
    try {
      const plans = [];
      let total = 0;
      for (const r of toDelete) {
        const ids = await actions.findEmailIds(r.email, { signal, onProgress: (n) => onProgress?.(`Counting emails… ${total + n} found`) });
        plans.push({ r, ids });
        total += ids.length;
      }
      if (total > 0) {
        await actions.trashIds(plans.flatMap((p) => p.ids), { signal, onProgress: (n) => onProgress?.(`Moving ${n} of ${total} to Trash…`) });
      }
      for (const { r } of plans) {
        if (state.senders[r.email]) Object.assign(state.senders[r.email], { count: 0, cleaned: true, stillSending: false });
      }
      state.removedTotal = (state.removedTotal || 0) + total;
      out.trashed = total;
    } catch (err) {
      out.errors.push(`${err.message} Some emails may have been moved. Rescan to see the current counts.`);
    }
    await save?.();
  }
  return out;
}

// One plain paragraph describing what happened.
export function describeOutcome(o) {
  const parts = [];
  if (o.unsubscribed) parts.push(`${o.unsubscribed} unsubscribed`);
  if (o.manual) parts.push(`${o.manual} need one more click from you (see the Subscribed tab)`);
  if (o.failed) parts.push(`${o.failed} couldn't be unsubscribed`);
  if (o.trashed) parts.push(`${o.trashed} emails moved to Trash (Gmail keeps them 30 days)`);
  if (o.blocked.length) parts.push(`skipped ${o.blocked.join(', ')} because they look important`);
  if (!o.requested && !o.blocked.length) parts.push('nothing was selected');
  const text = `${parts.join('; ')}.`;
  return (text[0] || '').toUpperCase() + text.slice(1) + (o.errors.length ? ` ${o.errors.join(' ')}` : '');
}
