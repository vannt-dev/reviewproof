export type Severity = 'blocking' | 'major' | 'minor';
export type SourceKind = 'rule' | 'design' | 'legacy' | 'other';
export type Status = 'open' | 'verified' | 'reopened' | 'withdrawn';

export interface Location {
  file: string;
  line: number;
  sha: string;
}

export interface StatusEntry {
  round: number;
  status: Status;
  evidence?: string;
  location?: Location;
}

export interface Finding {
  id: string;
  round: number;
  severity: Severity;
  source: { kind: SourceKind; ref: string };
  location: Location;
  title: string;
  body?: string;
  history: StatusEntry[];
}

export type NewFinding = Omit<Finding, 'id' | 'round' | 'history'>;

export interface GateAttempt {
  name: string;
  attempt: number;
  argv: string[] | null;
  exitCode: number | null;
  result: 'pass' | 'fail' | 'not-checked';
  reason?: string;
  log?: string;
  /** The commit the checkout was at when the command ran; absent in attempts recorded before 0.3. */
  head?: string;
  /** Tracked files had uncommitted changes when the command ran. */
  dirty?: true;
  /** Set when the evidence is a CI check of the pull request, not a command run here. */
  kind?: 'ci';
  ci?: CiEvidence;
  at: string;
}

/** What the host said about a check at `GateAttempt.head`; no log is kept for it. */
export interface CiEvidence {
  /** The check's name on the host; the gate name is this, made safe (or the one given with --as). */
  check: string;
  conclusion: string;
  url?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface ReadMark {
  file: string;
  range?: [number, number];
  via: 'hook' | 'diff' | 'manual';
  partial?: true;
  agent?: string;
  at: string;
}

export interface Round {
  n: number;
  head: string;
  base: string;
  from: string;
  startedAt: string;
  gates: GateAttempt[];
  reads: ReadMark[];
  skips: { file: string; reason: string }[];
  verdict?: { value: 'pass' | 'not-yet'; summary: string; at: string };
  /** When `draft` last rendered the note; post only sends a draft written after the verdict. */
  draftAt?: string;
  post?: {
    id: string;
    url: string;
    approvedBy: string;
    at: string;
    /** The note of an earlier round was edited to this round's note, not a new one posted. */
    edited?: true;
    /** Findings posted on their lines with post --inline. */
    inline?: InlinePosted[];
  };
}

/** A finding posted as a comment on its line: the comment (or the review holding it). */
export interface InlinePosted {
  finding: string;
  id: string;
  url: string;
}

export interface PrRef {
  /** `local`: a branch of a checkout with no pull request; no forge is ever called for it. */
  host: 'github' | 'gitlab' | 'local';
  hostname: string;
  project: string;
  number: number;
  /** A local round's branch, which stands where a pull request's number does. */
  branch?: string;
}

export interface Ledger {
  schemaVersion: 1;
  /** `baseRef`: the base a local round was started against, as it was named; later rounds keep it. */
  pr: PrRef & { url: string; title: string; baseRef?: string };
  rounds: Round[];
  findings: Finding[];
}
