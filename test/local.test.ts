import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../src/cli.ts';
import { handleHook } from '../src/hook.ts';
import type { Host } from '../src/hosts.ts';
import { allReads } from '../src/reads.ts';
import { LedgerStore } from '../src/store.ts';
import type { Ledger, PrRef } from '../src/types.ts';
import { git, passTest, type Result } from './e2e-helper.ts';

const tmp: string[] = [];
test.after(() => {
  for (const d of tmp) fs.rmSync(d, { recursive: true, force: true });
});

// A local round must never reach a forge: any use of the host fails the command.
const noForge = new Proxy({}, {
  get() {
    throw new Error('a forge was called');
  },
}) as Host;

interface Local {
  root: string;
  checkout: string;
  home: string;
  rp(...argv: string[]): Promise<Result>;
  commit(file: string, text: string): string;
}

function write(dir: string, file: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
}

function runner(cwd: string, home: string): Local['rp'] {
  return async (...argv) => {
    const r = { code: 0, out: '', err: '' };
    const log = mock.method(console, 'log', (...a: unknown[]) => void (r.out += `${a.join(' ')}\n`));
    const error = mock.method(console, 'error', (...a: unknown[]) => void (r.err += `${a.join(' ')}\n`));
    try {
      r.code = await run(argv, { host: noForge, cwd, home });
    } finally {
      log.mock.restore();
      error.mock.restore();
    }
    return r;
  };
}

// A repository with no remote: `base` holds one commit, `feat/x` two files more. The folder is
// named app, so the ledger key is local/app/feat/x.
function setup(base = 'main'): Local {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-local-'));
  tmp.push(root);
  const checkout = path.join(root, 'app');
  const home = path.join(root, 'home');
  fs.mkdirSync(checkout);
  git(checkout, 'init', '-q');
  git(checkout, 'symbolic-ref', 'HEAD', `refs/heads/${base}`);
  write(checkout, 'src/a.ts', 'one\ntwo\n');
  git(checkout, 'add', '-A');
  git(checkout, 'commit', '-q', '-m', 'base');
  git(checkout, 'switch', '-q', '-c', 'feat/x');
  const commit = (file: string, text: string): string => {
    write(checkout, file, text);
    git(checkout, 'add', '-A');
    git(checkout, 'commit', '-q', '-m', `change ${file}`);
    return git(checkout, 'rev-parse', 'HEAD');
  };
  write(checkout, 'src/b.ts', 'b\n');
  commit('src/a.ts', 'one\nTWO\nthree\n');
  write(home, 'config.json', JSON.stringify({ requiredGates: ['test'] }));
  return { root, checkout, home, rp: runner(checkout, home), commit };
}

const ref: PrRef = { host: 'local', hostname: 'local', project: 'app', number: 0, branch: 'feat/x' };
const ledger = (s: Local): Ledger => new LedgerStore(s.home).load(ref)!;

async function ok(s: Local, ...argv: string[]): Promise<Result> {
  const r = await s.rp(...argv);
  assert.equal(r.code, 0, `${argv.join(' ')}: ${r.err}`);
  return r;
}

function findings(s: Local, at: string, severity = 'major'): string {
  const file = path.join(s.root, 'findings.json');
  fs.writeFileSync(file, JSON.stringify([{ severity, source: { kind: 'rule', ref: 'R1' }, at, title: 'wrong' }]));
  return file;
}

test('start --local reviews the branch against its merge-base with the base, under local/<repo>/<branch>', async () => {
  const s = setup();
  const base = git(s.checkout, 'rev-parse', 'main');
  const head = git(s.checkout, 'rev-parse', 'HEAD');
  const r = await ok(s, 'start', '--local');
  assert.equal(r.out, `round 1 of local/app/feat/x: head ${head}, 2 changed files since ${base} (base main)\n`);
  assert.ok(fs.existsSync(path.join(s.home, 'local', 'app', 'feat', 'x', 'ledger.json')));
  const l = ledger(s);
  assert.deepEqual(l.pr, { ...ref, url: 'local/app/feat/x', title: 'feat/x', baseRef: 'main' });
  assert.deepEqual([l.rounds[0]?.head, l.rounds[0]?.base, l.rounds[0]?.from], [head, base, base]);
  assert.match((await s.rp('start', '--local')).err, /unchanged since round 1/);
});

test('a local round runs offline from diff to draft and SARIF, and a later round carries its findings', async () => {
  const s = setup();
  await ok(s, 'start', '--local');
  assert.match((await ok(s, 'diff')).out, /\+three/);
  await ok(s, ...passTest);
  assert.match((await ok(s, 'add', findings(s, 'src/a.ts:3'))).out, /added F1-1/);
  const status = (await ok(s, 'status')).out;
  assert.match(status, /^local\/app\/feat\/x round 1: head /);
  assert.match(status, /coverage: read 2 of 2 changed files/);
  assert.match((await ok(s, 'verdict', 'not-yet', '--summary', 'One finding open.')).out, /round 1: not-yet, 1 open/);
  assert.match((await ok(s, 'draft')).out, /## Review round 1 \(head \w+\)\n\n\*\*Verdict: not-yet\.\*\*/);
  assert.match(git(s.home, 'log', '--format=%s', '-1'), /^local\/app\/feat\/x round 1: not-yet, 1 open$/);
  const out = path.join(s.root, 'out.sarif');
  await ok(s, 'export', '--sarif', '--out', out);
  const sarif = JSON.parse(fs.readFileSync(out, 'utf8')) as { runs: { versionControlProvenance?: unknown; results: unknown[] }[] };
  // local/app/feat/x is no repository URI: a local round states no provenance.
  assert.equal(sarif.runs[0]?.versionControlProvenance, undefined);
  assert.equal(sarif.runs[0]?.results.length, 1);

  const judged = git(s.checkout, 'rev-parse', 'HEAD');
  const fixed = s.commit('src/a.ts', 'one\nTWO\n3\n');
  const moved = await s.rp('verdict', 'pass', '--summary', 'Fixed.');
  assert.equal(moved.code, 1);
  assert.match(moved.err, new RegExp(`head moved: feat/x is at ${fixed}, round 1 reviewed ${judged}; start the next round with reviewproof start --local`));
  const next = await ok(s, 'start', '--local');
  assert.match(next.out, new RegExp(`^round 2 of local/app/feat/x: head ${fixed}, 1 changed file since ${judged} \\(base main\\)`));
  await ok(s, 'read', 'src/a.ts');
  await ok(s, ...passTest);
  await ok(s, 'mark', 'F1-1', 'verified');
  assert.match((await ok(s, 'verdict', 'pass', '--summary', 'Fixed.')).out, /round 2: pass, 0 open/);
});

test('post, gate ci and backtest refuse a local round', async () => {
  const s = setup();
  await ok(s, 'start', '--local');
  await ok(s, 'diff');
  await ok(s, ...passTest);
  await ok(s, 'verdict', 'pass', '--summary', 'Clean.');
  await ok(s, 'draft');
  const post = await s.rp('post', '--approved-by', 'alice');
  assert.equal(post.code, 1);
  assert.match(post.err, /reviewproof post: local\/app\/feat\/x is a local round with no pull request: /);
  for (const argv of [['gate', 'ci', 'lint'], ['gate', 'ci', '--all']]) {
    const ci = await s.rp(...argv);
    assert.equal(ci.code, 1);
    assert.match(ci.err, /reviewproof gate ci: local\/app\/feat\/x is a local round with no pull request: .*gate run/);
  }
  const back = await s.rp('backtest', 'local/app/feat/x');
  assert.equal(back.code, 1);
  assert.match(back.err, /reviewproof backtest: local\/app\/feat\/x is a local round: backtest replays a merged pull request/);
  assert.equal(ledger(s).rounds[0]?.post, undefined);
});

test('start --local takes no <pr>, --base needs --local, and start says both forms when given neither', async () => {
  const s = setup();
  assert.match((await s.rp('start', '--local', 'o/r#1')).err, /--local takes no <pr>/);
  assert.match((await s.rp('start', 'o/r#1', '--base', 'main')).err, /--base goes with --local/);
  assert.match((await s.rp('start')).err, /missing <pr> \(or --local\)/);
  assert.equal(fs.existsSync(path.join(s.home, 'local')), false);
});

test('start --local needs a branch with commits the base lacks', async () => {
  const s = setup();
  git(s.checkout, 'switch', '-q', '--detach');
  assert.match((await s.rp('start', '--local')).err, /the checkout is on no branch \(detached HEAD\): run git switch <branch>/);
  git(s.checkout, 'switch', '-q', 'main');
  assert.match((await s.rp('start', '--local')).err, /nothing to review: main has no commit that main lacks; name another base with --base <ref>/);
  git(s.checkout, 'switch', '-q', 'feat/x');
  assert.match((await s.rp('start', '--local', '--base', 'nope')).err, /base "nope" is not a commit in this checkout/);
});

test('the base is origin/HEAD, else main or master, else --base; later rounds keep the one given', async () => {
  const s = setup('trunk');
  const none = await s.rp('start', '--local');
  assert.equal(none.code, 1);
  assert.match(none.err, /no base branch found \(origin\/HEAD, origin\/main, origin\/master, main, master\): name it with --base <ref>/);
  assert.match((await ok(s, 'start', '--local', '--base', 'trunk')).out, /\(base trunk\)$/m);
  s.commit('src/c.ts', 'c\n');
  assert.match((await ok(s, 'start', '--local')).out, /^round 2 .*\(base trunk\)$/m);
  // origin/HEAD wins over a local main once the repository has one.
  git(s.checkout, 'branch', 'main', 'feat/x~1');
  git(s.checkout, 'update-ref', 'refs/remotes/origin/dev', 'trunk');
  git(s.checkout, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/dev');
  git(s.checkout, 'switch', '-q', '-c', 'feat/y');
  s.commit('src/d.ts', 'd\n');
  assert.match((await ok(s, 'start', '--local')).out, /^round 1 of local\/app\/feat\/y: .*4 changed files since \w+ \(base origin\/dev\)$/m);
});

test('start --local notes uncommitted changes, which are not part of the round', async () => {
  const s = setup();
  write(s.checkout, 'src/a.ts', 'not committed\n');
  const r = await ok(s, 'start', '--local');
  assert.match(r.out, /^note: uncommitted changes are not part of the round \(it reviews the commit \w{7}\)$/m);
});

test('a linked worktree keys its local round by the repository folder, not its own', async () => {
  const s = setup();
  const tree = path.join(s.root, 'elsewhere');
  git(s.checkout, 'worktree', 'add', '-q', '-b', 'feat/w', tree);
  write(tree, 'w.ts', 'w\n');
  git(tree, 'add', '-A');
  git(tree, 'commit', '-q', '-m', 'w');
  const r = await runner(tree, s.home)('start', '--local');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^round 1 of local\/app\/feat\/w: /);
});

test('a Read through the hook counts on a local round', async () => {
  const s = setup();
  await ok(s, 'start', '--local');
  const file = path.join(s.checkout, 'src', 'b.ts');
  handleHook({ hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: file } }, s.home);
  const round = ledger(s).rounds[0]!;
  assert.deepEqual(allReads(new LedgerStore(s.home), ref, round).map((m) => m.file), ['src/b.ts']);
  assert.match((await ok(s, 'status')).out, /coverage: read 1 of 2 changed files/);
});

test('a branch name becomes folder names every OS takes, one-to-one', () => {
  const store = new LedgerStore('home');
  const dir = (branch: string, project = 'app') => store.dirFor({ ...ref, project, branch });
  assert.equal(dir('fix/a<b>|"c'), path.join('home', 'local', 'app', 'fix', 'a%3Cb%3E%7C%22c'));
  assert.equal(dir('a%3Cb'), path.join('home', 'local', 'app', 'a%253Cb'));
  assert.equal(dir('v1./x', 'my app'), path.join('home', 'local', 'my%20app', 'v1%2E', 'x'));
  assert.notEqual(dir('feat/x'), dir('feat-x'));
});
