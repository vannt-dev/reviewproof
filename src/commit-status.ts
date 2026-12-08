import { currentStatus } from './rounds.ts';
import type { Ledger, Severity } from './types.ts';

/** The status's name on the commit: the one a branch protection rule requires. */
export const STATUS_CONTEXT = 'reviewproof';
/** GitHub refuses a commit status description longer than this. */
export const DESCRIPTION_MAX = 140;

export interface CommitStatus {
  state: 'success' | 'failure' | 'pending';
  context: typeof STATUS_CONTEXT;
  description: string;
  target_url: string;
}

export function fitDescription(text: string): string {
  return text.length <= DESCRIPTION_MAX ? text : `${text.slice(0, DESCRIPTION_MAX - 3)}...`;
}

const SEVERITIES: readonly Severity[] = ['blocking', 'major', 'minor'];

/**
 * The status the ledger gives the pull request's head. Only the latest round speaks for it: a
 * verdict of another head is stale, and no verdict is pending. `files` (read and changed, for the
 * description) is asked only for a pass.
 */
export function commitStatus(
  ledger: Ledger | null,
  head: string,
  prUrl: string,
  files: () => { read: number; total: number },
): CommitStatus {
  const status = (state: CommitStatus['state'], description: string, url = prUrl): CommitStatus => ({
    state, context: STATUS_CONTEXT, description: fitDescription(description), target_url: url,
  });
  const round = ledger?.rounds.at(-1);
  if (!ledger || !round) return status('pending', 'not reviewed yet');
  if (round.head.toLowerCase() !== head.toLowerCase()) {
    return status('pending', `not reviewed yet: the review is of ${round.head.slice(0, 7)}, the head is ${head.slice(0, 7)}`);
  }
  const v = round.verdict;
  if (!v) return status('pending', `review in progress: round ${round.n} has no verdict yet`);
  const url = round.post?.url ?? prUrl;
  if (v.value === 'pass') {
    const { read, total } = files();
    return status('success', `approved: ${read}/${total} files read`, url);
  }
  const open = ledger.findings.filter((f) => ['open', 'reopened'].includes(currentStatus(f)));
  const counts = SEVERITIES.map((s) => [s, open.filter((f) => f.severity === s).length] as const)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${s}`);
  return status('failure', `changes requested: ${counts.join(', ') || 'see the review note'}`, url);
}
