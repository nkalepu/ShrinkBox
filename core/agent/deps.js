// Real dependencies for the tools. Tests and the benchmark pass fakes with the same shape instead:
//   deps.getSenders()            -> { [email]: SenderRecord }
//   deps.listIds(query, max)     -> [messageId]
//   deps.getMessageMeta(id)      -> { id, internalDate, labelIds, snippet, sizeEstimate, subject }
//   deps.now()                   -> ms
import { loadState } from '../storage.js';
import { listMessageIds } from '../gmail.js';
import { getMessageMeta } from '../gmail-extra.js';

export const makeRealDeps = ({ signal } = {}) => ({
  getSenders: async () => (await loadState()).senders,
  listIds: (query, max) => listMessageIds(query, max, null, signal),
  getMessageMeta: (id) => getMessageMeta(id, signal),
  now: () => Date.now(),
});
