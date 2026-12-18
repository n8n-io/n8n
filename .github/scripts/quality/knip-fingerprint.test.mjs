import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { knipFingerprint } from './knip-fingerprint.mjs';

const env = {
	GITHUB_REPOSITORY: 'org/repo',
	GITHUB_EVENT_NAME: 'pull_request',
	GITHUB_WORKFLOW_SHA: 'a'.repeat(40),
	GITHUB_RUN_ID: '123',
	GITHUB_RUN_ATTEMPT: '1',
	RUNNER_OS: 'Linux',
	RUNNER_ARCH: 'X64',
	RUNNER_ENVIRONMENT: 'github-hosted',
	ImageOS: 'ubuntu24',
	ImageVersion: '20261201.1.0',
};
const head = { sha: 'b'.repeat(40), repo: { full_name: 'org/repo', fork: false } };
const pr = { number: 42, head, author_association: 'MEMBER' };
const event = { action: 'labeled', pull_request: pr };
const local = {
	commit: 'c'.repeat(40),
	tree: 'd'.repeat(40),
	lockfile: '1'.repeat(64),
	knipConfig: '2'.repeat(64),
	manifest: '3'.repeat(64),
	workspace: '4'.repeat(64),
	turboConfig: '5'.repeat(64),
	node: '26.15.1',
	pnpm: '12.29.0',
	knip: '6.35.1',
	turbo: '2.11.4',
};

it('identifies repeated inputs independently of run ID and attempt', () => {
	const first = knipFingerprint(env, event, local);
	const repeat = knipFingerprint(
		{ ...env, GITHUB_RUN_ID: '456', GITHUB_RUN_ATTEMPT: '2' },
		event,
		local,
	);
	assert.ok(first.comparisonKey);
	assert.match(first.comparisonKey, /^[a-f0-9]{64}$/);
	assert.equal(repeat.comparisonKey, first.comparisonKey);
	assert.equal(repeat.attempt, '2');
});

it('separates different checkouts, configuration, tools, runners and trust contexts', () => {
	const { comparisonKey } = knipFingerprint(env, event, local);
	for (const [field, value] of Object.entries(local)) {
		const changed = knipFingerprint(env, event, { ...local, [field]: '9' + value.slice(1) });
		assert.ok(changed.comparisonKey, field);
		assert.notEqual(changed.comparisonKey, comparisonKey, field);
	}
	const fork = { ...head, repo: { full_name: 'fork/repo', fork: true } };
	for (const changed of [
		knipFingerprint({ ...env, GITHUB_WORKFLOW_SHA: 'e'.repeat(40) }, event, local),
		knipFingerprint({ ...env, RUNNER_OS: 'Windows' }, event, local),
		knipFingerprint({ ...env, RUNNER_ARCH: 'ARM64' }, event, local),
		knipFingerprint({ ...env, ImageVersion: '20261205.1.0' }, event, local),
		knipFingerprint(env, { ...event, action: 'edited' }, local),
		knipFingerprint(env, { ...event, pull_request: { ...pr, head: fork } }, local),
		knipFingerprint(
			env,
			{ ...event, pull_request: { ...pr, author_association: 'CONTRIBUTOR' } },
			local,
		),
	]) {
		assert.ok(changed.comparisonKey);
		assert.notEqual(changed.comparisonKey, comparisonKey);
	}
});

it('does not compare incomplete inputs or version ranges', () => {
	const noFork = { ...head, repo: { full_name: 'org/repo' } };
	for (const incomplete of [
		...Object.keys(local).map((field) =>
			knipFingerprint(env, event, { ...local, [field]: undefined }),
		),
		knipFingerprint(env, event, { ...local, knip: '^6.35.1' }),
		knipFingerprint({ ...env, GITHUB_WORKFLOW_SHA: '' }, event, local),
		knipFingerprint({ ...env, RUNNER_ARCH: ' ' }, event, local),
		knipFingerprint(env, { pull_request: event.pull_request }, local),
		knipFingerprint(env, { ...event, pull_request: { ...pr, head: noFork } }, local),
	]) {
		assert.equal(incomplete.eligible, false);
		assert.equal(incomplete.comparisonKey, null);
	}
});

it('compares merge groups without a PR but never as a PR checkout', () => {
	const queue = { ...env, GITHUB_EVENT_NAME: 'merge_group' };
	const group = { action: 'checks_requested', merge_group: { head_sha: local.commit } };
	const result = knipFingerprint(queue, group, local);
	assert.ok(result.comparisonKey);
	assert.notEqual(result.comparisonKey, knipFingerprint(env, event, local).comparisonKey);
	assert.equal(knipFingerprint(queue, event, local).comparisonKey, null);
});

it('reports a missing event in the ineligible summary and stderr', (t) => {
	const cwd = mkdtempSync(join(tmpdir(), 'knip-summary-'));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const summary = join(cwd, 'summary');
	writeFileSync(summary, 'Previous step\n');
	const script = join(import.meta.dirname, 'knip-fingerprint.mjs');
	const { status, stderr } = spawnSync(process.execPath, [script], {
		cwd,
		encoding: 'utf8',
		env: { ...env, GITHUB_STEP_SUMMARY: summary },
	});
	assert.equal(status, 0, stderr);
	const text = readFileSync(summary, 'utf8');
	assert.match(text, /^Previous step\n## Knip/);
	assert.match(text, /"eligible": false/);
	assert.match(text, /"comparisonKey": null/);
	assert.match(text, /Missing required env var: GITHUB_EVENT_PATH/);
	assert.match(stderr, /Missing required env var: GITHUB_EVENT_PATH/);
});
