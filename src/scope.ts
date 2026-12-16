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

/** The hunks of each file of a diff, in the order of its `diff --git` headers. */
export function parseHunks(text: string): Hunk[][] {
  const files: Hunk[][] = [];
  let cur: Hunk[] | null = null;
  let hunk: Hunk | null = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      cur = [];
      files.push(cur);
      hunk = null;
    } else if (!cur) {
      continue;
    } else if (line.startsWith('@@')) {
      hunk = { removed: [], added: [] };
      cur.push(hunk);
    } else if (!hunk) {
      // The header: `--- a/x` and `+++ b/x` are not changed lines.
      continue;
    } else if (line.startsWith('+')) hunk.added.push(line.slice(1));
    else if (line.startsWith('-')) hunk.removed.push(line.slice(1));
  }
  return files;
}

/** How a language writes comments: line prefixes, block delimiters, and ` * ` doc lines. */
export interface CommentKinds {
  line: string[];
  block: [string, string][];
  star: boolean;
}

const C: CommentKinds = { line: ['//'], block: [['/*', '*/']], star: true };
const CSS: CommentKinds = { line: [], block: [['/*', '*/']], star: false };
const SCSS: CommentKinds = { line: ['//'], block: [['/*', '*/']], star: false };
const HASH: CommentKinds = { line: ['#'], block: [], star: false };
const SQL: CommentKinds = { line: ['--'], block: [['/*', '*/']], star: false };
const DASH: CommentKinds = { line: ['--'], block: [], star: false };
const TAG: CommentKinds = { line: [], block: [['<!--', '-->']], star: false };

// Kept small on purpose: a file type missing here is never comment-only, which is the safe side.
const BY_EXT: Record<string, CommentKinds> = {
  ...Object.fromEntries(
    'ts tsx mts cts js jsx mjs cjs java kt kts go rs c h cc cpp hpp cs swift dart scala'.split(' ').map((e) => [e, C]),
  ),
  css: CSS,
  scss: SCSS,
  less: SCSS,
  ...Object.fromEntries('py pyi sh bash zsh rb yml yaml toml mk dockerfile'.split(' ').map((e) => [e, HASH])),
  sql: SQL,
  lua: DASH,
  hs: DASH,
  ...Object.fromEntries('html htm xml svg vue md markdown'.split(' ').map((e) => [e, TAG])),
};
const BY_NAME: Record<string, CommentKinds> = { Makefile: HASH, GNUmakefile: HASH, Dockerfile: HASH };

// Leading whitespace is meaning in these: only trailing whitespace and line endings are format.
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

const strict = (file: string): boolean => STRICT_NAME.has(base(file)) || STRICT_EXT.has(ext(file));

// Comments that a tool reads (linters, type checkers, build tags, shebangs, encodings) are code.
const DIRECTIVE =
  /^(eslint|@ts-|prettier-ignore|istanbul |c8 |biome-ignore|noqa|type:|pylint:|mypy:|pyright:|fmt:|go:|\+build|nolint|-\*-|syntax=|escape=|\/\s*<(reference|amd))/;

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
    // ` * text` inside a doc comment; `* 2;` ending a statement is code.
    if (kinds.star && /^\*(\s|$)/.test(t) && !t.endsWith(';')) {
      out.push(directive('*', t.slice(1)) ? 'code' : 'comment');
      continue;
    }
    out.push('code');
  }
  return close === null ? out : null;
}

/**
 * format: every hunk removes and adds the same lines once whitespace is set aside (in
 * indentation-sensitive files only trailing whitespace and line endings); comment: the code lines
 * match that way and only comment lines differ; code: anything else.
 */
export function classify(file: string, hunks: Hunk[]): 'format' | 'comment' | 'code' {
  const keepIndent = strict(file);
  // Spaces between two word characters stay (`return x` is not `returnx`); the rest go.
  const norm = (l: string): string =>
    keepIndent ? l.trimEnd() : l.trim().replace(/\s+/g, ' ').replace(/ (?=\W)|(?<=\W) /g, '');
  const seq = (lines: string[]): string[] => lines.map(norm).filter((l) => keepIndent || l !== '');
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

/**
 * The round's changed files that touch no code. New, deleted and renamed files are changes of their
 * own and are never listed; nor are binary files, mode-only changes or the files in `leaveOut`.
 */
export function outsideCode(repo: string, from: string, to: string, leaveOut: Set<string>): Outside {
  const text = diffText(repo, from, to);
  const hunks = parseHunks(text);
  const out: Outside = { format: [], comment: [] };
  parseDiff(text).forEach((f, i) => {
    const h = hunks[i] ?? [];
    if (f.status !== 'M' || f.binary || h.length === 0 || leaveOut.has(f.file)) return;
    const c = classify(f.file, h);
    if (c !== 'code') out[c].push(f.file);
  });
  return out;
}
