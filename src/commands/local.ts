import path from 'node:path';
import type { PrInfo } from '../rounds.ts';
import type { PrRef } from '../types.ts';
import { git } from './context.ts';

// Tried in this order when no base is named; none needs the network.
const BASES = ['origin/main', 'origin/master', 'main', 'master'];

function commit(checkout: string, rev: string): string | null {
  try {
    return git(checkout, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]).trim();
  } catch {
    return null;
  }
}

// The repository's folder, also from a linked worktree (whose own folder may be named anything):
// the folder holding the shared .git, or a bare repository's own name.
function repoName(checkout: string): string {
  const common = path.resolve(checkout, git(checkout, ['rev-parse', '--git-common-dir']).trim());
  return path.basename(common) === '.git' ? path.basename(path.dirname(common)) : path.basename(common, '.git');
}

/** The local round of the branch the checkout is on: local/<repository folder>/<branch>. */
export function localRef(checkout: string): PrRef {
  let branch: string;
  try {
    branch = git(checkout, ['symbolic-ref', '--quiet', '--short', 'HEAD']).trim();
  } catch {
    throw new Error('the checkout is on no branch (detached HEAD): run git switch <branch>');
  }
  return { host: 'local', hostname: 'local', project: repoName(checkout), number: 0, branch };
}

// What the repository itself says its main branch is, else the usual names.
function defaultBase(checkout: string): string {
  let origin: string | null = null;
  try {
    origin = git(checkout, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).trim();
  } catch {
    // no origin, or it names no default branch
  }
  const found = [...(origin ? [origin] : []), ...BASES].find((b) => commit(checkout, b) !== null);
  if (found === undefined) throw new Error(`no base branch found (origin/HEAD, ${BASES.join(', ')}): name it with --base <ref>`);
  return found;
}

/** What a host's resolve answers for a pull request, from git alone; `baseRef` is the base as named. */
export function resolveLocal(checkout: string, ref: PrRef, baseRef = defaultBase(checkout)): PrInfo & { baseRef: string } {
  const name = `local/${ref.project}/${ref.branch}`;
  const base = commit(checkout, baseRef);
  if (base === null) throw new Error(`base "${baseRef}" is not a commit in this checkout: name one with --base <ref>`);
  const head = git(checkout, ['rev-parse', 'HEAD']).trim();
  let fork: string;
  try {
    fork = git(checkout, ['merge-base', base, head]).trim();
  } catch {
    throw new Error(`${ref.branch} and base ${baseRef} share no commit: name another base with --base <ref>`);
  }
  if (fork === head) {
    throw new Error(`nothing to review: ${ref.branch} has no commit that ${baseRef} lacks; name another base with --base <ref>`);
  }
  return { url: name, title: ref.branch ?? '', head, base, baseRef };
}

/** Where the round's branch is now, as a host would name a pull request's head. */
export function localHead(checkout: string, ref: PrRef): string {
  const head = commit(checkout, `refs/heads/${ref.branch}`);
  if (head === null) throw new Error(`branch ${ref.branch} is gone from the checkout`);
  return head;
}
