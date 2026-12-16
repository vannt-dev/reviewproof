import { commitStatus } from '../commit-status.ts';
import { loadConfig } from '../config.ts';
import { parsePrRef } from '../hosts.ts';
import { formatLocation } from '../location.ts';
import { carried, currentStatus } from '../rounds.ts';
import { verdictBlockers } from '../verdict.ts';
import {
  assertPr, bullets, checkoutOf, count, coverageOf, evidenceOf, openReview, outsideOf, prName, take, type Args,
  type Command,
  type Env, type Review,
} from './context.ts';

// The summary is not written yet; a neutral one leaves only the round's own blockers.
const NEUTRAL_SUMMARY = 'status';

const status: Command = {
  args: '[--publish [<pr>] [--dry-run]]',
  about: 'gates, coverage, open findings and what still blocks verdict pass; --publish: as a GitHub commit status',
  options: { publish: { type: 'boolean' }, 'dry-run': { type: 'boolean' } },
  async run(env, a) {
    if (a.values.publish === true) return publish(env, a);
    if (a.values['dry-run'] === true) throw new Error('--dry-run goes with --publish');
    take(a);
    const r = openReview(env);
    const { ledger: l, round } = r;
    const cov = coverageOf(env, r);
    const names = [...new Set([...r.config.requiredGates, ...round.gates.map((g) => g.name)])];
    const gates = names.map((n) => {
      const mine = round.gates.filter((g) => g.name === n);
      return mine.length === 0 ? `${n} missing` : `${n} ${mine.at(-1)?.result} (${mine.at(-1)?.ci ? 'ci, ' : ''}${count(mine.length, 'attempt')})`;
    });
    const total = cov.read.length + cov.partial.length + cov.unread.length;
    const open = l.findings.filter((f) => ['open', 'reopened'].includes(currentStatus(f)));
    const blockers = verdictBlockers(l, cov, r.config, 'pass', NEUTRAL_SUMMARY, evidenceOf(r));
    const outside = outsideOf(r, cov);
    const touched = outside.format.length + outside.comment.length > 0;
    const out = [
      `${prName(r.ref)} round ${round.n}: head ${round.head}, diff from ${round.from}`,
      `gates: ${gates.join(', ') || 'none'}`,
      `coverage: read ${cov.read.length} of ${count(total, 'changed file')}`,
      ...(touched
        ? [`outside the code: ${count(outside.format.length, 'whitespace-only file')}, ${count(outside.comment.length, 'comment-only file')}`]
        : []),
      ...list('unread', cov.unread),
      ...list('partly read', cov.partial),
      ...list('skipped', cov.skipped.map((s) => `${s.file} (${s.reason})`)),
      ...list('carried without a status', carried(l).map((f) => `${f.id} ${f.title}`)),
      ...list('open findings', open.map((f) => `${f.id} ${f.severity} ${formatLocation(f.location)} ${f.title}`)),
    ];
    if (round.verdict) out.push(`verdict: ${round.verdict.value}: ${round.verdict.summary}`);
    if (round.post) out.push(`posted: ${round.post.url} (approved by ${round.post.approvedBy})`);
    out.push(blockers.length > 0 ? `verdict pass is blocked by:\n${bullets(blockers)}` : 'verdict pass is allowed');
    console.log(out.join('\n'));
    return 0;
  },
};

// The status goes on the pull request's head as the host has it: on a pull_request run of GitHub
// Actions the checkout is a merge commit, which a branch protection rule never looks at.
async function publish(env: Env, a: Args): Promise<number> {
  const dry = a.values['dry-run'] === true;
  // Claude Code sets CLAUDECODE=1 in the commands it runs: a success status lets the PR merge.
  if (!dry && process.env.CLAUDECODE === '1') throw new Error('publish from your own terminal or from CI, not from the agent');
  const [input] = a.positionals.length === 0 ? [] : take(a, '<pr>');
  // Named, the ledger is read from REVIEWPROOF_HOME with no active review: a ledger home cloned in CI.
  const active = input === undefined ? assertPr(openReview(env), 'there is no pull request to set a status on') : null;
  const ref = active?.ref ?? parsePrRef(input ?? '');
  const host = env.host(ref);
  if (!host.setStatus) throw new Error('commit statuses are published on GitHub only');
  const pr = await host.resolve(ref);
  const ledger = active?.ledger ?? env.store.load(ref);
  const s = commitStatus(ledger, pr.head, pr.url, () => {
    const round = ledger?.rounds.at(-1);
    if (!ledger || !round) throw new Error(`no ledger for ${prName(ref)}`);
    const checkout = active?.checkout ?? checkoutOf(env.cwd);
    const r: Review = active ?? { checkout, ref, ledger, round, config: loadConfig(checkout, env.home) };
    const cov = coverageOf(env, r);
    return { read: cov.read.length, total: cov.read.length + cov.partial.length + cov.unread.length };
  });
  const endpoint = `repos/${ref.project}/statuses/${pr.head}`;
  if (dry) {
    const on = ref.hostname === 'github.com' ? '' : ` (on ${ref.hostname})`;
    console.log(`POST ${endpoint}${on}
${JSON.stringify(s, null, 2)}`);
    return 0;
  }
  await host.setStatus(ref, pr.head, s);
  console.log(`published ${s.context} ${s.state} on ${pr.head.slice(0, 7)}: ${s.description}`);
  return 0;
}

const list = (title: string, items: string[]): string[] => (items.length > 0 ? [`${title}:`, bullets(items)] : []);

export const statusCommands: Record<string, Command> = { status };
