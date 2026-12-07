// Run status helpers shared by the runner, the PO ledger and the API.

export const ACTION_LABELS = { approve: 'Approved by reviewer', reject: 'Rejected by reviewer', request_info: 'More information requested' };

export const STATUS_LABELS = {
  processing: 'Processing',
  approved: 'Approved for payment',
  review: 'Needs human review',
  rejected: 'Rejected / blocked',
  info_requested: 'More info requested',
};

/** The status a run has now: the last reviewer action wins, otherwise the system decision. */
export function currentStatus(run) {
  if (run.status === 'processing') return 'processing';
  const last = run.reviewerActions && run.reviewerActions[run.reviewerActions.length - 1];
  if (last) return { approve: 'approved', reject: 'rejected', request_info: 'info_requested' }[last.action];
  if (!run.decision) return 'review';
  return { approved: 'approved', review: 'review', blocked: 'rejected' }[run.decision.outcome];
}
