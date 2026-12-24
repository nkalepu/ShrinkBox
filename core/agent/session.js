// State shared by the tools and the validator during one run.
export const createSession = () => ({
  inspected: new Set(), // sender emails some tool has returned data for
  signals: {}, // email -> { replied, starred }, from check_engagement
  impact: null, // { numbers } from the last estimate_impact
  staged: [], // [{ email, name, action }] waiting for the user's Approve click
});
