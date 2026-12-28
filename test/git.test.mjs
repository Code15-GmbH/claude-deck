import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { checksOf, findGh, makeGitState, parsePr, parseStatus } from '../server/git.mjs';

const STATUS = `# branch.oid abc
# branch.head feat/x
# branch.upstream origin/feat/x
# branch.ab +2 -1
1 .M N... 100644 100644 100644 a b src/a.js
? new.txt
`;

test('parseStatus counts changed files and commits ahead and behind', () => {
  assert.deepEqual(parseStatus(STATUS), { dirty: 2, ahead: 2, behind: 1, upstream: true });
  assert.deepEqual(parseStatus('# branch.head main\n'), { dirty: 0, ahead: 0, behind: 0, upstream: false });
  assert.deepEqual(parseStatus(undefined), { dirty: 0, ahead: 0, behind: 0, upstream: false });
  assert.equal(parseStatus('# branch.ab odd').ahead, 0);
});

test('checksOf sums a pull request up in one word', () => {
  assert.equal(checksOf(undefined), '');
  assert.equal(checksOf([]), '');
  assert.equal(checksOf([{ conclusion: 'SUCCESS' }, { state: 'SUCCESS' }]), 'pass');
  assert.equal(checksOf([{ conclusion: 'SUCCESS' }, { status: 'IN_PROGRESS', conclusion: '' }]), 'pending');
  assert.equal(checksOf([{}]), 'pending');
  assert.equal(checksOf([{ status: 'IN_PROGRESS' }, { conclusion: 'failure' }]), 'fail');
});

test('parsePr', () => {
  assert.equal(parsePr('not json'), null);
  assert.equal(parsePr('{}'), null);
  assert.equal(parsePr('null'), null);
  assert.deepEqual(parsePr(JSON.stringify({ number: 7, state: 'OPEN', isDraft: true, url: 'u', statusCheckRollup: [{ conclusion: 'SUCCESS' }] })),
    { number: 7, state: 'DRAFT', checks: 'pass', url: 'u' });
  assert.deepEqual(parsePr(JSON.stringify({ number: 8, state: 'MERGED', isDraft: true })), { number: 8, state: 'MERGED', checks: '', url: '' });
});

test('findGh prefers the Homebrew paths', () => {
  assert.equal(findGh((p) => p === '/usr/local/bin/gh'), '/usr/local/bin/gh');
  assert.equal(findGh(() => false), 'gh');
  assert.equal(typeof findGh(), 'string');
});

test('makeGitState: status from git, pull request from gh only with an upstream, both cached', async () => {
  let now = 0;
  const exec = vi.fn((cmd, args, opts, cb) => {
    if (cmd === 'git') return cb(null, args[1] === '/repo' ? STATUS : '# branch.head main\n');
    cb(null, JSON.stringify({ number: 12, state: 'OPEN', statusCheckRollup: [{ conclusion: 'FAILURE' }], url: 'u' }));
  });
  const state = makeGitState({ exec, gh: '/bin/gh', now: () => now });
  const want = { dirty: 2, ahead: 2, behind: 1, pr: { number: 12, state: 'OPEN', checks: 'fail', url: 'u' } };
  assert.deepEqual(await state('/repo', 'feat/x'), want);
  assert.deepEqual(exec.mock.calls[1].slice(0, 3), ['/bin/gh', ['pr', 'view', 'feat/x', '--json', 'number,state,isDraft,url,statusCheckRollup'], { timeout: 8000, cwd: '/repo' }]);
  assert.deepEqual(await state('/repo', 'feat/x'), want);
  assert.equal(exec.mock.calls.length, 2); // both from the cache
  now = 30e3; // the status is asked again, the pull request not yet
  await state('/repo', 'feat/x');
  assert.equal(exec.mock.calls.length, 3);
  now = 200e3;
  await state('/repo', 'feat/x');
  assert.equal(exec.mock.calls.length, 5);

  assert.deepEqual(await state('/plain', 'main'), { dirty: 0, ahead: 0, behind: 0, pr: null }); // no upstream: gh is not asked
  assert.deepEqual(await state('/repo', ''), { dirty: 2, ahead: 2, behind: 1, pr: null });
  assert.equal(exec.mock.calls.filter((c) => c[0] === '/bin/gh').length, 2);

  const none = makeGitState({ exec: (cmd, args, opts, cb) => cb(new Error('not a repo')) });
  assert.equal(await none('/tmp', 'x'), null);
  assert.equal(typeof makeGitState(), 'function');
});
