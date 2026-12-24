// Pure arithmetic over the stored scan. No model, no Gmail, no guessing.
import { pick, ok, fail, checkArgs, lookup } from './common.js';

const WEEKS = 52; // the scan covers one year

const round1 = (n) => Math.round(n * 10) / 10;
const human = (bytes) => (bytes >= 1048576 ? `${round1(bytes / 1048576)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

const tool = {
  name: 'estimate_impact',
  description: 'Work out how many emails per week would stop, how many emails exist in total, and roughly how much storage would be freed, for a list of senders.',
  parameters: { type: 'object', properties: pick('senders'), required: ['senders'] },

  async run(args, deps) {
    const bad = checkArgs(tool, args);
    if (bad) return bad;
    if (!args.senders.length) return fail('Give at least one sender.');
    const recs = new Map();
    for (const ref of args.senders) {
      const { rec, error } = await lookup(ref, deps);
      if (error) return error;
      recs.set(rec.email, rec);
    }
    const list = [...recs.values()];
    const perSender = list.map((r) => ({ sender: r.name || r.email, email: r.email, emails: r.count, emails_per_week: round1(r.count / WEEKS) }));
    const total = list.reduce((t, r) => t + r.count, 0);
    const sizes = list.map((r) => r.sizeEstimate);
    const storage = sizes.every((s) => typeof s === 'number') ? human(sizes.reduce((a, b) => a + b, 0)) : 'unknown';
    const perWeek = round1(total / WEEKS);

    return ok({
      senders: list.length,
      total_emails: total,
      emails_per_week_stopped: perWeek,
      storage_freed: storage,
      basis: `Counts are from the last year of subscription email, divided by ${WEEKS} weeks.`,
      per_sender: perSender,
      // Every figure the model may quote in its summary.
      _numbers: [list.length, total, perWeek, Math.round(perWeek), ...perSender.flatMap((p) => [p.emails, p.emails_per_week, Math.round(p.emails_per_week)])],
    });
  },
};

export default tool;
