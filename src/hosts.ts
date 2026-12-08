import type { CommitStatus } from './commit-status.ts';
import type { PrInfo } from './rounds.ts';
import type { InlinePosted, PrRef } from './types.ts';
import { GitHub } from './github.ts';
import { GitLab } from './gitlab.ts';

/** A finding to comment on its line: an added line of the pull request's diff at `head`. */
export interface InlineComment {
  finding: string;
  file: string;
  /** The file's path at the base, when it was renamed. */
  from?: string;
  line: number;
  body: string;
}

export interface InlineRequest {
  head: string;
  /** The round's summary note, which every inline comment belongs to. */
  note: string;
  comments: InlineComment[];
}

/** One check run or commit status as the host reports it for a commit. */
export interface CiCheck {
  name: string;
  /** The conclusion, or the status while there is none yet (queued, in_progress, pending). */
  conclusion: string;
  /** The commit the host says it ran on. */
  sha: string;
  url?: string;
  startedAt?: string;
  completedAt?: string;
}

/** A review or a line comment as the host reports it; who wrote it and on which commit. */
interface Said {
  by: string;
  /** Written by an app or a bot account, not a person. */
  bot: boolean;
  body: string;
  /** The commit the review or the comment was made on. */
  commit: string;
  at: string;
  url: string;
}

/** A merged pull request's reviews and line comments, for backtest. */
export interface ReviewHistory {
  url: string;
  title: string;
  merged: boolean;
  /** The pull request's author. */
  author: string;
  head: string;
  base: string;
  reviews: Said[];
  /** Line comments; `line` is null on a comment about the whole file, `reply` on an answer in a thread. */
  comments: (Said & { file: string; line: number | null; reply: boolean })[];
}

export interface Host {
  resolve(ref: PrRef): Promise<PrInfo>;
  comment(ref: PrRef, body: string): Promise<{ id: string; url: string }>;
  /** Replaces a comment's body; null when the comment is gone (deleted), any other failure throws. */
  updateComment(ref: PrRef, id: string, body: string): Promise<{ id: string; url: string } | null>;
  readComment(ref: PrRef, id: string): Promise<string>;
  /** Posts the comments on their lines; `posted` hears of each as soon as it exists on the host. */
  inline(ref: PrRef, req: InlineRequest, posted: (p: InlinePosted[]) => void): Promise<void>;
  /** Every check run and commit status of a commit; absent on a host whose checks are not read. */
  checks?(ref: PrRef, sha: string): Promise<CiCheck[]>;
  /** A pull request's reviews and line comments; absent on a host whose history is not read. */
  history?(ref: PrRef): Promise<ReviewHistory>;
  /** Sets a commit status on a commit; absent on a host that is not written to this way. */
  setStatus?(ref: PrRef, sha: string, status: CommitStatus): Promise<void>;
}

const FORMS = [
  'https://github.com/o/r/pull/12',
  'o/r#12',
  'https://<host>/g/sub/r/-/merge_requests/7',
  'gitlab:g/r!7',
];

function bad(input: string): Error {
  return new Error(`cannot read "${input}" as a pull request. Accepted forms:\n  ${FORMS.join('\n  ')}`);
}

// The project becomes folder names and API paths, so empty and ".." segments are refused.
function ref(input: string, host: PrRef['host'], hostname: string, project: string, n: string): PrRef {
  const parts = project.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..' || /[\\:]/.test(p)) || (host === 'github' && parts.length !== 2)) {
    throw new Error(`invalid project "${project}" in "${input}"`);
  }
  return { host, hostname, project, number: Number(n) };
}

export function parsePrRef(input: string): PrRef {
  const s = input.trim();
  const short = /^([^#\s]*\/[^#\s]*)#(\d+)$/.exec(s);
  if (short?.[1] && short[2]) return ref(s, 'github', 'github.com', short[1], short[2]);
  const lab = /^gitlab:([^!\s]+)!(\d+)$/.exec(s);
  if (lab?.[1] && lab[2]) return ref(s, 'gitlab', 'gitlab.com', lab[1], lab[2]);
  // Not new URL(): it would silently resolve ".." segments away before they can be refused.
  const url = /^https?:\/\/([^/?#\s]+)(\/[^?#\s]*)/.exec(s);
  if (!url?.[1] || !url[2]) throw bad(s);
  const mr = /^\/(.+)\/-\/merge_requests\/(\d+)(?:\/|$)/.exec(url[2]);
  if (mr?.[1] && mr[2]) return ref(s, 'gitlab', url[1], mr[1], mr[2]);
  const pull = /^\/(.+)\/pull\/(\d+)(?:\/|$)/.exec(url[2]);
  if (pull?.[1] && pull[2]) return ref(s, 'github', url[1], pull[1], pull[2]);
  throw bad(s);
}

export function hostFor(r: PrRef): Host {
  if (r.host === 'local') throw new Error(`local/${r.project}/${r.branch} is a local round: it has no pull request on a host`);
  return r.host === 'github' ? new GitHub() : new GitLab();
}

// Hosts may normalise line endings and trailing blanks when they store a note.
export function sameNote(a: string, b: string): boolean {
  const norm = (t: string): string =>
    t.replace(/\r\n/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').trimEnd();
  return norm(a) === norm(b);
}
