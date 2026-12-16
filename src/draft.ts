import type { Coverage } from './coverage.ts';
import { evidenceLines, type EvidenceState } from './evidence.ts';
import { offHead } from './gates.ts';
import { currentStatus } from './rounds.ts';
import type { Outside } from './scope.ts';
import type { Finding, GateAttempt, Ledger, Location, Round } from './types.ts';

// A pipe or line break inside a cell would split the table row.
const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const at = (loc: Location): string => `${loc.file}:${loc.line}@${loc.sha}`;

// The last attempt decides; the failed ones before it stay in sight, and where it ran.
function gateLine(name: string, round: Round): string {
  const mine = round.gates.filter((g) => g.name === name);
  const last = mine[mine.length - 1] as GateAttempt;
  const why = last.result === 'not-checked' ? ` (${last.reason ?? ''})` : '';
  const where = last.head ? ` at ${last.head.slice(0, 7)}` : '';
  const off = offHead(round, last);
  const failed = mine.filter((g) => g !== last && g.result === 'fail').map((g) => g.attempt);
  const before = failed.length ? ` (attempt${failed.length === 1 ? '' : 's'} ${failed.join(', ')} failed)` : '';
  if (last.ci) {
    // A CI check has no local log: the line names the check and links its run instead.
    const check = last.ci.check === name ? '' : ` (check \`${last.ci.check.replace(/`/g, "'")}\`)`;
    const url = last.ci.url ? ` (${last.ci.url})` : '';
    return `- ci: ${name}${check} ${last.result}${where}${url}, ${mine.length} attempt${mine.length === 1 ? '' : 's'}${before}`;
  }
  return `- ${name}: ${last.result}${why}${where}${off ? ` (${off})` : ''}, ${mine.length} attempt${mine.length === 1 ? '' : 's'}${before}`;
}

function carriedLine(f: Finding, round: number): string {
  const entry = f.history.find((h) => h.round === round);
  const proof = [entry?.evidence, entry?.location && at(entry.location)].filter(Boolean).join('; ');
  return `- ${f.id} ${f.title}: ${currentStatus(f)}${proof ? ` (${proof})` : ''}`;
}

/** Where a finding stands now: a reopened finding's new line, else where it was found. */
export function whereNow(f: Finding): Location {
  return f.history.at(-1)?.location ?? f.location;
}

// The table holds one line per finding; the reasoning a reader needs to act on it goes below.
// Reopened findings keep their reasoning too: the note of their own round may since be edited.
function details(findings: Finding[]): string[] {
  const withBody = findings.filter((f) => f.body?.trim());
  if (withBody.length === 0) return [];
  return [
    '### Details',
    '',
    ...withBody.flatMap((f) => [`**${f.id} ${cell(f.title)}** (${at(whereNow(f))})`, '', (f.body ?? '').trim(), '']),
  ];
}

const SHOWN = 3;

// The note names a skipped file only while that stays short: files a config glob left out are
// counted under the glob, files skipped for one reason under that reason (a few names, then a count).
function skippedText(skipped: Coverage['skipped']): string {
  const groups = new Map<string, { files: string[]; pattern?: string; reason: string }>();
  for (const s of skipped) {
    const key = s.pattern !== undefined ? `glob ${s.pattern}` : `reason ${s.reason}`;
    const g = groups.get(key) ?? { files: [], reason: s.reason, ...(s.pattern !== undefined ? { pattern: s.pattern } : {}) };
    g.files.push(s.file);
    groups.set(key, g);
  }
  return [...groups.values()]
    .map((g) => {
      if (g.files.length === 1) return `${g.files[0]} (${g.reason})`;
      if (g.pattern !== undefined) return `${g.files.length} files matching \`${g.pattern}\` (${g.reason})`;
      const names = g.files.slice(0, SHOWN).join(', ');
      const more = g.files.length > SHOWN ? ` and ${g.files.length - SHOWN} more` : '';
      return `${g.files.length} files (${g.reason}): ${names}${more}`;
    })
    .join(', ');
}

// A few names, then a count, as the skipped files are shown.
function someFiles(files: string[]): string {
  if (files.length === 1) return files[0] as string;
  const more = files.length > SHOWN ? ` and ${files.length - SHOWN} more` : '';
  return `${files.length} files: ${files.slice(0, SHOWN).join(', ')}${more}`;
}

// For information: a reader may go through these faster. They still count for coverage and the verdict.
function outsideLines(o: Outside | null): string[] {
  if (!o || o.format.length + o.comment.length === 0) return [];
  return [
    '### Changes outside the code',
    '',
    'Found by a mechanical check of the round diff, for information only: these files still count for coverage and the verdict.',
    '',
    ...(o.format.length > 0 ? [`- whitespace only: ${someFiles(o.format)}`] : []),
    ...(o.comment.length > 0 ? [`- comments only: ${someFiles(o.comment)}`] : []),
    '',
  ];
}

export function renderDraft(
  l: Ledger,
  cov: Coverage,
  evidence: EvidenceState | null = null,
  outside: Outside | null = null,
): string {
  const round = l.rounds[l.rounds.length - 1];
  if (!round) throw new Error('ledger has no round yet; start one first');
  const v = round.verdict;
  const mine = l.findings.filter((f) => f.round === round.n);
  const earlier = l.findings.filter((f) => f.round < round.n && f.history.some((h) => h.round === round.n));
  const rows = mine.map(
    (f) =>
      `| ${f.id} | ${f.severity} | ${f.source.kind}: ${cell(f.source.ref)} | ${cell(at(f.location))} | ${cell(f.title)} |`,
  );
  const names = [...new Set(round.gates.map((g) => g.name))];
  const skipped = skippedText(cov.skipped);
  const total = cov.read.length + cov.partial.length + cov.unread.length;
  return [
    `## Review round ${round.n} (head ${round.head})`,
    '',
    v ? `**Verdict: ${v.value}.** ${v.summary}` : '**Verdict:** not decided yet.',
    '',
    '### Findings',
    '',
    // A table with no rows renders as a lone header; say none, as the other sections do.
    ...(rows.length > 0 ? ['| id | severity | source | location | title |', '| --- | --- | --- | --- | --- |', ...rows] : ['none']),
    '',
    ...details([...mine, ...earlier.filter((f) => currentStatus(f) === 'reopened')]),
    '### Carried findings',
    '',
    ...(earlier.length > 0 ? earlier.map((f) => carriedLine(f, round.n)) : ['none']),
    '',
    '### Gates',
    '',
    ...(names.length > 0 ? names.map((n) => gateLine(n, round)) : ['none']),
    '',
    ...evidenceLines(evidence),
    '### Coverage',
    '',
    `read ${cov.read.length} of ${total} changed files (opened with Read or reviewproof diff)${skipped ? `; skipped: ${skipped}` : ''}`,
    '',
    ...outsideLines(outside),
  ].join('\n');
}
