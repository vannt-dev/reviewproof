import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { LedgerStore } from '../src/store.ts';
import { passTest, ref, removeTmp, setup, steps } from './e2e-helper.ts';

test.after(removeTmp);

test('a whitespace-only file is listed by status and the draft, and still blocks until read', async () => {
  const s = setup();
  s.push('src/b.ts', 'b   \n');
  await steps(s, ['start', 'o/r#1'], passTest);
  let r = await s.rp('status');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^outside the code: 1 whitespace-only file, 0 comment-only files$/m);
  // Informational only: the unread file still blocks the verdict.
  r = await s.rp('verdict', 'pass', '--summary', 'Ready.');
  assert.equal(r.code, 1);
  assert.match(r.err, /file src\/b\.ts unread/);

  await steps(s, ['diff'], ['verdict', 'pass', '--summary', 'Ready.'], ['draft']);
  const draft = path.join(new LedgerStore(s.home).dirFor(ref), 'drafts', 'round-1.md');
  assert.match(fs.readFileSync(draft, 'utf8'), /^- whitespace only: src\/b\.ts$/m);
  // post renders the note again and compares: the section must come out the same.
  r = await s.rp('post', '--approved-by', 'tester');
  assert.equal(r.code, 0, r.err);
  assert.match(s.host.comments.get('101') ?? '', /### Changes outside the code/);
});

test('status prints no outside-the-code line when every change is code', async () => {
  const s = setup();
  await steps(s, ['start', 'o/r#1']);
  assert.doesNotMatch((await s.rp('status')).out, /outside the code/);
});
