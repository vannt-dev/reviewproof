import assert from 'node:assert/strict';
import test from 'node:test';
import { commitStatus, DESCRIPTION_MAX, fitDescription } from '../src/commit-status.ts';
import { addFinding } from '../src/rounds.ts';
import type { Ledger } from '../src/types.ts';
import { ready } from './ready-ledger.ts';

const PR = 'https://github.com/o/r/pull/1';
const files = () => ({ read: 12, total: 12 });
const at = { file: 'a.ts', line: 1, sha: 'h2' };

function withVerdict(l: Ledger, value: 'pass' | 'not-yet'): Ledger {
  const round = l.rounds.at(-1);
  if (round) round.verdict = { value, summary: 'x', at: '2026-12-08T00:00:00.000Z' };
  return l;
}

test('verdict pass at the head is success with the files read', () => {
  const s = commitStatus(withVerdict(ready(), 'pass'), 'h2', PR, files);
  assert.deepEqual(s, { state: 'success', context: 'reviewproof', description: 'approved: 12/12 files read', target_url: PR });
});

test('a posted round links its note', () => {
  const l = withVerdict(ready(), 'pass');
  const round = l.rounds.at(-1);
  if (round) round.post = { id: '7', url: `${PR}#issuecomment-7`, approvedBy: 'alice', at: '' };
  assert.equal(commitStatus(l, 'h2', PR, files).target_url, `${PR}#issuecomment-7`);
});

test('verdict not-yet is failure counting the open findings by severity', () => {
  const l = ready();
  addFinding(l, { severity: 'major', source: { kind: 'rule', ref: 'R1' }, location: at, title: 'a' });
  addFinding(l, { severity: 'blocking', source: { kind: 'rule', ref: 'R1' }, location: at, title: 'b' });
  addFinding(l, { severity: 'major', source: { kind: 'rule', ref: 'R1' }, location: at, title: 'c' });
  addFinding(l, { severity: 'major', source: { kind: 'rule', ref: 'R1' }, location: at, title: 'd' });
  const s = commitStatus(withVerdict(l, 'not-yet'), 'h2', PR, files);
  assert.equal(s.state, 'failure');
  assert.equal(s.description, 'changes requested: 1 blocking, 3 major');
});

test('verdict not-yet with no open finding still asks for changes', () => {
  const s = commitStatus(withVerdict(ready(), 'not-yet'), 'h2', PR, files);
  assert.equal(s.state, 'failure');
  assert.equal(s.description, 'changes requested: see the review note');
});

test('no verdict for the head is pending', () => {
  const s = commitStatus(ready(), 'h2', PR, files);
  assert.equal(s.state, 'pending');
  assert.equal(s.description, 'review in progress: round 2 has no verdict yet');
});

test('a verdict for an older head is pending, not its old state', () => {
  const s = commitStatus(withVerdict(ready(), 'pass'), 'abcdef0123456789', PR, files);
  assert.equal(s.state, 'pending');
  assert.equal(s.description, 'not reviewed yet: the review is of h2, the head is abcdef0');
});

test('the head is compared without case', () => {
  const l = withVerdict(ready(), 'pass');
  const round = l.rounds.at(-1);
  if (round) round.head = 'ABCDEF';
  assert.equal(commitStatus(l, 'abcdef', PR, files).state, 'success');
});

test('no ledger is pending', () => {
  const s = commitStatus(null, 'h2', PR, files);
  assert.deepEqual(s, { state: 'pending', context: 'reviewproof', description: 'not reviewed yet', target_url: PR });
});

test('files are counted only for a pass', () => {
  let asked = 0;
  commitStatus(withVerdict(ready(), 'not-yet'), 'h2', PR, () => (asked++, files()));
  commitStatus(ready(), 'h2', PR, () => (asked++, files()));
  assert.equal(asked, 0);
});

test('the description is cut to what GitHub takes', () => {
  assert.equal(fitDescription('short'), 'short');
  const long = fitDescription('x'.repeat(300));
  assert.equal(long.length, DESCRIPTION_MAX);
  assert.ok(long.endsWith('...'));
});
