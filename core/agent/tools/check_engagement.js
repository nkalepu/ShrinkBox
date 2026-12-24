import { pool } from '../../util.js';
import { pick, ok, fail, checkArgs, lookup, SAFE_ADDRESS } from './common.js';

const SAMPLE = 50;

const tool = {
  name: 'check_engagement',
  description: 'For one sender over the last N days (default 60, max 365): how many emails arrived, how many you read, starred, and how many times you wrote to them. Uses a sample of up to 50 emails.',
  parameters: {
    type: 'object',
    properties: { ...pick('sender'), days: { type: 'integer', minimum: 1, maximum: 365 } },
    required: ['sender'],
  },

  async run(args, deps) {
    const bad = checkArgs(tool, args);
    if (bad) return bad;
    const { rec, error } = await lookup(args.sender, deps);
    if (error) return error;
    if (!SAFE_ADDRESS.test(rec.email)) return fail('That sender address cannot be searched safely.');
    const days = args.days || 60;

    const ids = await deps.listIds(`from:${rec.email} newer_than:${days}d`, SAMPLE + 1);
    const truncated = ids.length > SAMPLE;
    const sample = ids.slice(0, SAMPLE);
    const metas = [];
    await pool(sample, 8, async (id) => { metas.push(await deps.getMessageMeta(id)); });

    const unread = metas.filter((m) => m.labelIds.includes('UNREAD')).length;
    const starred = metas.filter((m) => m.labelIds.includes('STARRED')).length;
    const read = metas.length - unread;
    const sent = await deps.listIds(`in:sent to:${rec.email} newer_than:${days}d`, 20);

    return ok({
      sender: rec.name || rec.email,
      email: rec.email,
      days,
      emails_checked: metas.length,
      is_sample: truncated,
      note: truncated ? `More than ${SAMPLE} emails arrived; these figures cover the newest ${SAMPLE}.` : 'These figures cover every email in the period.',
      read,
      unread,
      read_percent: metas.length ? Math.round((100 * read) / metas.length) : null,
      starred,
      you_replied_count: sent.length,
      _email: rec.email,
      _signals: { replied: sent.length > 0, starred: starred > 0 },
    });
  },
};

export default tool;
