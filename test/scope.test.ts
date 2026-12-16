import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classify, commentKinds, outsideCode, parseHunks } from '../src/scope.ts';

const added = (...lines: string[]) => [{ removed: [], added: lines }];
const swap = (removed: string[], added: string[]) => [{ removed, added }];

test('parseHunks keeps every changed line, a removed SQL comment included, one entry per file', () => {
  const text = [
    'diff --git a/q.sql b/q.sql',
    'index 1..2 100644',
    '--- a/q.sql',
    '+++ b/q.sql',
    '@@ -1 +1 @@',
    '--- old note',
    '+-- new note',
    '@@ -9,0 +10 @@',
    '+select 1;',
    'diff --git a/x.ts b/x.ts',
    '--- a/x.ts',
    '+++ b/x.ts',
    '@@ -1 +1 @@',
    '-a',
    '\\ No newline at end of file',
    '+a',
    'diff --git a/old.ts b/new.ts',
    'similarity index 100%',
    'rename from old.ts',
    'rename to new.ts',
    '',
  ].join('\n');
  assert.deepEqual(parseHunks(text), [
    {
      mode: false,
      hunks: [
        { removed: ['-- old note'], added: ['-- new note'] },
        { removed: [], added: ['select 1;'] },
      ],
    },
    { mode: false, hunks: [{ removed: ['a'], added: ['a'] }] },
    { mode: false, hunks: [] },
  ]);
  assert.deepEqual(parseHunks('diff --git a/r.sh b/r.sh\nold mode 100644\nnew mode 100755\n'), [{ mode: true, hunks: [] }]);
});

test('whitespace, line endings and blank lines alone are format-only', () => {
  assert.equal(classify('a.ts', swap(['a=1;', '  b'], ['a = 1;  ', '\tb'])), 'format');
  assert.equal(classify('a.ts', swap(['x\r', 'y\r'], ['x', 'y'])), 'format');
  assert.equal(classify('a.ts', added('', '   ')), 'format');
  assert.equal(classify('a.ts', swap(['a'], ['b'])), 'code');
});

test('in indentation-sensitive files only trailing whitespace and line endings are format-only', () => {
  assert.equal(classify('app.py', swap(['    x = 1  ', 'y\r'], ['    x = 1', 'y'])), 'format');
  assert.equal(classify('app.py', swap(['    x = 1'], ['x = 1'])), 'code');
  assert.equal(classify('ci.yml', swap(['  a: 1'], ['    a: 1'])), 'code');
  assert.equal(classify('Makefile', swap(['\tcc'], ['  cc'])), 'code');
  assert.equal(classify('README.md', swap(['    code'], ['code'])), 'code');
});

test('comment-only: changed lines are comments for the language, the code is the same', () => {
  assert.equal(classify('a.ts', added('// why')), 'comment');
  assert.equal(classify('a.ts', swap(['// old', 'x = 1;'], ['x = 1;', '// new'])), 'comment');
  assert.equal(classify('a.ts', added('/**', ' * Doc.', ' */')), 'comment');
  assert.equal(classify('a.ts', added('/* a */')), 'comment');
  assert.equal(classify('app.py', added('# why')), 'comment');
  assert.equal(classify('run.sh', swap(['# a'], ['# b'])), 'comment');
  assert.equal(classify('q.sql', swap(['-- a'], ['-- b'])), 'comment');
  assert.equal(classify('page.html', added('<!-- note -->')), 'comment');
  assert.equal(classify('page.html', added('<!--', 'note', '-->')), 'comment');
  assert.equal(classify('a.css', added('/* note */')), 'comment');
  // A comment line with a whitespace change next to it is still comment-only.
  assert.equal(classify('a.ts', swap(['x=1;'], ['x = 1;', '// why'])), 'comment');
});

test('code that looks like a comment elsewhere stays code', () => {
  // Commenting code out changes the code.
  assert.equal(classify('a.ts', swap(['run();'], ['// run();'])), 'code');
  assert.equal(classify('a.ts', added('/* a */ run();')), 'code');
  assert.equal(classify('a.ts', added('#private = 1;')), 'code');
  assert.equal(classify('a.ts', added('--i;')), 'code');
  assert.equal(classify('a.ts', added('*gen() {}')), 'code');
  assert.equal(classify('a.ts', added(' * 2;')), 'code');
  // A ` * ` line counts only with its `/*` on the same side: alone it may be a wrapped operand.
  assert.equal(classify('a.rs', swap(['* rate'], ['* tax'])), 'code');
  assert.equal(classify('a.ts', added(' * one more doc line')), 'code');
  assert.equal(classify('a.c', added('#include <x.h>')), 'code');
  assert.equal(classify('a.css', added('* { margin: 0 }')), 'code');
  assert.equal(classify('README.md', added('* item')), 'code');
  assert.equal(classify('README.md', added('# Title')), 'code');
  assert.equal(classify('data.json', added('// x')), 'code');
});

test('an opener or closer without its partner in the same hunk side is code', () => {
  // A lone /* in one hunk and */ in another comment out the unchanged code between them.
  const split = [
    { removed: [], added: ['/* off'] },
    { removed: [], added: ['*/'] },
  ];
  assert.equal(classify('a.ts', split), 'code');
  assert.equal(classify('a.ts', added(' */')), 'code');
  assert.equal(classify('page.html', added('<!-- off')), 'code');
  assert.equal(classify('page.html', added('-->')), 'code');
  // Moving an unbalanced line with whitespace only is still format-only.
  assert.equal(classify('a.ts', swap(['/*'], ['  /*'])), 'format');
});

test('comments that steer a tool are code', () => {
  for (const line of [
    '// eslint-disable-next-line',
    '// @ts-expect-error',
    '/// <reference path="x" />',
    '//go:build linux',
    '// +build linux',
    '/* istanbul ignore next */',
    '// prettier-ignore',
  ]) {
    assert.equal(classify('a.ts', added(line)), 'code', line);
  }
  for (const line of ['#!/usr/bin/env python3', '# type: ignore', '# noqa: E501', '# -*- coding: utf-8 -*-', '# fmt: off']) {
    assert.equal(classify('app.py', added(line)), 'code', line);
  }
  assert.equal(classify('Dockerfile', added('# syntax=docker/dockerfile:1')), 'code');
});

test('commentKinds: languages and file names with a comment table, others none', () => {
  assert.ok(commentKinds('src/a.tsx'));
  assert.ok(commentKinds('build/Dockerfile'));
  assert.ok(commentKinds('Makefile'));
  assert.equal(commentKinds('data.json'), null);
  assert.equal(commentKinds('notes.txt'), null);
  // Lua's --[[ and Haskell's --> are code that a `--` prefix would hide.
  assert.equal(commentKinds('a.lua'), null);
  assert.equal(commentKinds('a.hs'), null);
});

// Real git: the round's diff, statuses and binaries come from the repository.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-scope-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
};
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: 'pipe' }).trim();
const put = (f: string, data: string | Buffer) => fs.writeFileSync(path.join(root, f), data);

git('init', '-q');
// A Windows runner converts line endings on commit unless told not to: the CRLF case needs them kept.
git('config', 'core.autocrlf', 'false');
put('ws.ts', 'const a=1;\nfunction f() {\n  return a;\n}\n');
put('crlf.ts', 'x();\ny();\n');
put('trail.py', 'def f():\n    return 1\n');
put('indent.py', 'if x:\n    y()\n');
put('com.ts', 'run();\n');
put('mixed.ts', 'run();\n');
put('gone.ts', 'a();\n');
put('moved.ts', 'one();\ntwo();\nthree();\nfour();\nfive();\n');
put('img.png', Buffer.from([137, 80, 0, 1, 2, 3]));
put('lock.json', '{"a":1}\n');
put('nested.ts', 'function a() {\n  if (x) {\n    if (y) {\n      go();\n    }\n  }\n}\nfunction b() {\n  if (x) {\n    stop();\n  }\n}\n');
put('ci.yml', 'a:\n  b: 1\n');
put('run.sh', 'echo hi\n');
git('add', '-A');
git('commit', '-q', '-m', 'one');
const from = git('rev-parse', 'HEAD');
put('ws.ts', 'const a = 1;\n\nfunction f() {\n    return a;   \n}\n');
put('crlf.ts', 'x();\r\ny();\r\n');
put('trail.py', 'def f():   \n    return 1\t\n');
put('indent.py', 'if x:\n        y()\n');
put('com.ts', '// Runs it.\nrun();\n');
put('mixed.ts', '// Runs it.\nrun(1);\n');
put('new.ts', '  \n');
git('rm', '-q', 'gone.ts');
git('mv', 'moved.ts', 'renamed.ts');
put('renamed.ts', 'one();\ntwo();\nthree();\nfour();\nfive();  \n');
put('img.png', Buffer.from([137, 80, 0, 9, 9, 9]));
put('lock.json', '{ "a": 1 }\n');
// Re-indented from 2 to 4 spaces: git pairs the closing braces of different blocks.
put('nested.ts', 'function a() {\n    if (x) {\n        if (y) {\n            go();\n        }\n    }\n}\nfunction b() {\n    if (x) {\n        stop();\n    }\n}\n');
put('ci.yml', 'a:  \r\n\n  b: 1\r\n');
put('run.sh', 'echo hi \n');
git('add', '-A');
git('update-index', '--chmod=+x', 'run.sh');
git('commit', '-q', '-m', 'two');
const to = git('rev-parse', 'HEAD');

test('outsideCode lists format-only and comment-only files of a real diff', () => {
  const out = outsideCode(root, from, to, new Set(['lock.json']));
  assert.deepEqual(out, { format: ['ci.yml', 'crlf.ts', 'nested.ts', 'trail.py', 'ws.ts'], comment: ['com.ts'] });
});

test('outsideCode never lists new, deleted, renamed, binary or left-out files', () => {
  const out = outsideCode(root, from, to, new Set());
  const listed = [...out.format, ...out.comment];
  for (const f of ['new.ts', 'gone.ts', 'renamed.ts', 'moved.ts', 'img.png', 'mixed.ts', 'indent.py', 'run.sh']) {
    assert.ok(!listed.includes(f), f);
  }
  assert.ok(out.format.includes('lock.json'));
});
