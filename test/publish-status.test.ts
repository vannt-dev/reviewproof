import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ready, removeTmp, steps } from './e2e-helper.ts';

test.after(removeTmp);

test('status --publish --dry-run prints the payload and posts nothing', async () => {
  const s = await ready();
  const r = await s.rp('status', '--publish', '--dry-run');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`^POST repos/o/r/statuses/${s.host.head}\n`));
  const payload = JSON.parse(r.out.slice(r.out.indexOf('\n') + 1)) as Record<string, string>;
  assert.deepEqual(payload, {
    state: 'pending',
    context: 'reviewproof',
    description: 'review in progress: round 1 has no verdict yet',
    target_url: 'https://github.com/o/r/pull/1',
  });
  assert.equal(s.host.statuses.length, 0);
});

test('status --publish posts success for a pass at the head', async () => {
  const s = await ready();
  await steps(s, ['verdict', 'pass', '--summary', 'Clean.']);
  const r = await s.rp('status', '--publish');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(s.host.statuses, [{
    sha: s.host.head,
    state: 'success',
    context: 'reviewproof',
    description: 'approved: 2/2 files read',
    target_url: 'https://github.com/o/r/pull/1',
  }]);
  assert.match(r.out, new RegExp(`published reviewproof success on ${s.host.head.slice(0, 7)}: approved: 2/2 files read`));
});

test('status --publish posts failure for not-yet, and exits 0', async () => {
  const s = await ready();
  await steps(s, ['verdict', 'not-yet', '--summary', 'Needs a test.']);
  const r = await s.rp('status', '--publish');
  assert.equal(r.code, 0, r.err);
  assert.equal(s.host.statuses[0]?.state, 'failure');
  assert.equal(s.host.statuses[0]?.description, 'changes requested: see the review note');
});

test('after a push the verdict is stale: pending on the new head', async () => {
  const s = await ready();
  await steps(s, ['verdict', 'pass', '--summary', 'Clean.']);
  const old = s.host.head;
  const head = s.push('src/b.ts', 'b2\n');
  await steps(s, ['status', '--publish']);
  assert.equal(s.host.statuses[0]?.sha, head);
  assert.equal(s.host.statuses[0]?.state, 'pending');
  assert.equal(s.host.statuses[0]?.description, `not reviewed yet: the review is of ${old.slice(0, 7)}, the head is ${head.slice(0, 7)}`);
});

test('a named pull request needs no active review (a ledger home cloned in CI)', async () => {
  const s = await ready();
  await steps(s, ['verdict', 'pass', '--summary', 'Clean.']);
  fs.rmSync(path.join(s.home, 'active.json'));
  await steps(s, ['status', '--publish', 'o/r#1']);
  assert.equal(s.host.statuses[0]?.state, 'success');
  // A pull request nobody reviewed yet waits for its review.
  await steps(s, ['status', '--publish', 'o/r#2']);
  assert.equal(s.host.statuses[1]?.state, 'pending');
  assert.equal(s.host.statuses[1]?.description, 'not reviewed yet');
});

test('status --publish refuses inside Claude Code; --dry-run is allowed there', async () => {
  const s = await ready();
  await steps(s, ['verdict', 'pass', '--summary', 'Clean.']);
  process.env.CLAUDECODE = '1';
  try {
    const r = await s.rp('status', '--publish');
    assert.equal(r.code, 1);
    assert.match(r.err, /publish from your own terminal or from CI, not from the agent/);
    assert.equal((await s.rp('status', '--publish', '--dry-run')).code, 0);
  } finally {
    delete process.env.CLAUDECODE;
  }
  assert.equal(s.host.statuses.length, 0);
});

test('--dry-run and a pull request go only with --publish', async () => {
  const s = await ready();
  assert.match((await s.rp('status', '--dry-run')).err, /--dry-run goes with --publish/);
  assert.match((await s.rp('status', 'o/r#1')).err, /unexpected argument "o\/r#1"/);
  assert.match((await s.rp('status')).out, /verdict pass is allowed/);
});
