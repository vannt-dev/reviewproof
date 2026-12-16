import { diffText, parseDiff } from './diff.ts';

/** One hunk of a `--unified=0` diff: the lines it removes and the lines it adds, without the sign. */
export interface Hunk {
  removed: string[];
  added: string[];
}

/** Changed files whose diff touches no code: whitespace only, or comments only. */
export interface Outside {
  format: string[];
  comment: string[];
}

/** Each file of a diff, in the order of its `diff --git` headers: its hunks, and a mode change. */
export function parseHunks(text: string): { hunks: Hunk[]; mode: boolean }[] {
  const files: { hunks: Hunk[]; mode: boolean }[] = [];
  let cur: { hunks: Hunk[]; mode: boolean } | null = null;
  let hunk: Hunk | null = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      cur = { hunks: [], mode: false };
      files.push(cur);
      hunk = null;
    } else if (!cur) {
      continue;
    } else if (line.startsWith('@@')) {
      hunk = { removed: [], added: [] };
      cur.hunks.push(hunk);
    } else if (!hunk) {
      // The header: `--- a/x` and `+++ b/x` are not changed lines.
      if (line.startsWith('old mode ')) cur.mode = true;
    } else if (line.startsWith('+')) hunk.added.push(line.slice(1));
    else if (line.startsWith('-')) hunk.removed.push(line.slice(1));
  }
  return files;
}

/** How a language writes comments: line prefixes and block delimiters. */
export interface CommentKinds {
  line: string[];
  block: [string, string][];
}

const C: CommentKinds = { line: ['//'], block: [['/*', '*/']] };
const CSS: CommentKinds = { line: [], block: [['/*', '*/']] };
const HASH: CommentKinds = { line: ['#'], block: [] };
const SQL: CommentKinds = { line: ['--'], block: [['/*', '*/']] };
const TAG: CommentKinds = { line: [], block: [['<!--', '-->']] };

// Kept small on purpose: a file type missing here is never comment-only, which is the safe side.
const BY_EXT: Record<string, CommentKinds> = {
  ...Object.fromEntries(
    'ts tsx mts cts js jsx mjs cjs java kt kts go rs c h cc cpp hpp cs swift dart scala scss less'
      .split(' ')
      .map((e) => [e, C]),
  ),
  css: CSS,
  ...Object.fromEntries('py pyi sh bash zsh rb yml yaml toml mk dockerfile'.split(' ').map((e) => [e, HASH])),
  sql: SQL,
  ...Object.fromEntries('html htm xml svg vue md markdown'.split(' ').map((e) => [e, TAG])),
};
const BY_NAME: Record<string, CommentKinds> = { Makefile: HASH, GNUmakefile: HASH, Dockerfile: HASH };

// Leading whitespace is meaning in these: only trailing whitespace, line endings and blank lines
// are set aside.
const STRICT_EXT = new Set('py pyi yml yaml md markdown mk sass pug haml coffee'.split(' '));
const STRICT_NAME = new Set(['Makefile', 'GNUmakefile']);

const base = (file: string): string => file.slice(file.lastIndexOf('/') + 1);
const ext = (file: string): string => {
  const name = base(file);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
};

export function commentKinds(file: string): CommentKinds | null {
  return BY_NAME[base(file)] ?? BY_EXT[ext(file)] ?? null;
}

export const indentMatters = (file: string): boolean => STRICT_NAME.has(base(file)) || STRICT_EXT.has(ext(file));

// Comments that a tool reads (linters, type checkers, build tags, shebangs, encodings) are code.
const DIRECTIVE =
  /^(eslint|@ts-|prettier-ignore|istanbul |c8 |biome-ignore|noqa|nolint|type:|pylint:|mypy:|pyright:|pragma|fmt:|go:|\+build|ignore:|ignore_for_file:|frozen_string_literal|-\*-|syntax=|escape=|\/\s*<(reference|amd))/i;

function directive(prefix: string, rest: string): boolean {
  if (prefix === '#' && rest.startsWith('!')) return true;
  return DIRECTIVE.test(rest.trim());
}

type Kind = 'code' | 'comment' | 'blank';

/**
 * What each line of one side of a hunk is. Null when an opener or closer has no partner on that
 * side: a lone `/*` or `*\/` comments code in or out that the hunk does not show.
 */
function sideKinds(kinds: CommentKinds | null, lines: string[]): Kind[] | null {
  const out: Kind[] = [];
  let close: string | null = null;
  for (const raw of lines) {
    const t = raw.trim();
    if (close !== null) {
      // Inside a block opened earlier on this side: comment up to the closer.
      const at = t.indexOf(close);
      const rest = at < 0 ? '' : t.slice(at + close.length).trim();
      if (at >= 0) close = null;
      out.push(rest !== '' || directive('', t.replace(/^\*\s*/, '')) ? 'code' : 'comment');
      continue;
    }
    if (t === '') {
      out.push('blank');
      continue;
    }
    if (!kinds) {
      out.push('code');
      continue;
    }
    const line = kinds.line.find((p) => t.startsWith(p));
    if (line !== undefined) {
      out.push(directive(line, t.slice(line.length)) ? 'code' : 'comment');
      continue;
    }
    const block = kinds.block.find(([open]) => t.startsWith(open));
    if (block) {
      const [open, end] = block;
      const body = t.slice(open.length);
      const at = body.indexOf(end);
      if (at < 0) close = end;
      const rest = at < 0 ? '' : body.slice(at + end.length).trim();
      out.push(rest !== '' || directive(open, body) ? 'code' : 'comment');
      continue;
    }
    // A closer here ends a comment that began before the hunk: the lines after it turn into code.
    if (kinds.block.some(([, end]) => t.includes(end))) return null;
    // A ` * text` line is not read as a comment unless its `/*` is on this side too: alone it
    // may as well be an operator line (`* rate`) of a wrapped expression.
    out.push('code');
  }
  return close === null ? out : null;
}

/**
 * The hunks of a whitespace-insensitive diff of one file. format: no hunk changes anything once
 * whitespace is set aside (in indentation-sensitive files only trailing whitespace and line
 * endings); comment: the code lines match that way and only comment lines differ; code: the rest.
 */
export function classify(file: string, hunks: Hunk[]): 'format' | 'comment' | 'code' {
  const keepIndent = indentMatters(file);
  const norm = (l: string): string => (keepIndent ? l.trimEnd() : l.replace(/\s+/g, ''));
  const seq = (lines: string[]): string[] => lines.map(norm).filter((l) => l.trim() !== '');
  const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
  const kinds = commentKinds(file);
  let comments = false;
  for (const h of hunks) {
    if (same(seq(h.removed), seq(h.added))) continue;
    const r = sideKinds(kinds, h.removed);
    const a = sideKinds(kinds, h.added);
    if (!r || !a) return 'code';
    const code = (lines: string[], k: Kind[]): string[] => seq(lines.filter((_, i) => k[i] !== 'comment'));
    if (!same(code(h.removed, r), code(h.added, a))) return 'code';
    comments = true;
  }
  return comments ? 'comment' : 'format';
}

// What git sets aside: all whitespace, or (where indentation matters) only the line ends.
const LOOSE = ['-w', '--ignore-blank-lines'];
const LOOSE_EOL = ['--ignore-space-at-eol', '--ignore-cr-at-eol', '--ignore-blank-lines'];

function hunksByFile(repo: string, from: string, to: string, extra: string[]): Map<string, Hunk[]> {
  const text = diffText(repo, from, to, extra);
  const hunks = parseHunks(text);
  // git leaves a file out of this diff when nothing but whitespace changed: no entry, no hunks.
  return new Map(parseDiff(text).map((f, i) => [f.file, hunks[i]?.hunks ?? []]));
}

/**
 * The round's changed files that touch no code. New, deleted and renamed files are changes of their
 * own and are never listed; nor are binary files, mode changes or the files in `leaveOut`.
 */
export function outsideCode(repo: string, from: string, to: string, leaveOut: Set<string>): Outside {
  const text = diffText(repo, from, to);
  const plain = parseHunks(text);
  const candidates = parseDiff(text)
    .filter((f, i) => f.status === 'M' && !f.binary && !plain[i]?.mode && (plain[i]?.hunks.length ?? 0) > 0)
    .map((f) => f.file)
    .filter((f) => !leaveOut.has(f));
  const out: Outside = { format: [], comment: [] };
  if (candidates.length === 0) return out;
  const loose = hunksByFile(repo, from, to, LOOSE);
  const eol = candidates.some(indentMatters) ? hunksByFile(repo, from, to, LOOSE_EOL) : loose;
  for (const file of candidates) {
    const c = classify(file, (indentMatters(file) ? eol : loose).get(file) ?? []);
    if (c !== 'code') out[c].push(file);
  }
  return out;
}
