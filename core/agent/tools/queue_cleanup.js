// STAGING ONLY. This file must never import the cleaner or unsubscriber: those run only from the
// Approve button. A test checks the imports.
import { protectionFor } from '../protected.js';
import { pick, ok, fail, checkArgs, lookup } from './common.js';

const tool = {
  name: 'queue_cleanup',
  description: 'Stage unsubscribe and/or delete actions for senders. Nothing happens until the user approves. Protected senders cannot be staged for deletion.',
  parameters: { type: 'object', properties: pick('senders', 'action'), required: ['senders', 'action'] },

  async run(args, deps) {
    const session = deps.session;
    const bad = checkArgs(tool, args);
    if (bad) return bad;
    if (!args.senders.length) return fail('Give at least one sender.');
    const staged = session?.staged || [];
    const added = [];
    for (const ref of args.senders) {
      const { rec, error } = await lookup(ref, deps);
      if (error) return error;
      if (args.action !== 'unsubscribe') {
        const p = protectionFor(rec, session?.signals?.[rec.email]);
        if (p.protected)
          return fail(`"${rec.name || rec.email}" looks important (${p.reasons.join(', ')}), so it cannot be staged for deletion. Put it in keep or unsure instead.`);
      }
      added.push({ email: rec.email, name: rec.name || rec.email, action: args.action });
    }
    for (const a of added) {
      const i = staged.findIndex((s) => s.email === a.email);
      if (i >= 0) staged[i] = a;
      else staged.push(a);
    }
    return ok({ staged_now: added.length, total_staged: staged.length, staged: staged.map((s) => ({ sender: s.name, email: s.email, action: s.action })), note: 'Staged only. Nothing has been sent or deleted.' });
  },
};

export default tool;
