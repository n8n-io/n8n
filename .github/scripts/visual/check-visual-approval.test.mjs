import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
	APPROVAL_LABEL,
	checkVisualApproval,
	evaluateVisualApproval,
} from './check-visual-approval.mjs';

const PUSHED_AT = '2026-12-03T10:00:00Z';
const permissions = { reviewer: 'write', admin: 'admin', triager: 'read', author: 'write' };

const labelEvent = (event, login, createdAt) => ({
	event,
	label: { name: APPROVAL_LABEL },
	actor: { login },
	created_at: createdAt,
});

const evaluate = (overrides) =>
	evaluateVisualApproval({
		labels: [APPROVAL_LABEL],
		events: [labelEvent('labeled', 'reviewer', '2026-12-03T11:00:00Z')],
		headPushedAt: PUSHED_AT,
		getPermission: async (login) => permissions[login],
		...overrides,
	});

describe('evaluateVisualApproval', () => {
	it('approves a label from someone else with write access after the push', async () => {
		assert.deepEqual(await evaluate({}), {
			approved: true,
			login: 'reviewer',
			at: '2026-12-03T11:00:00Z',
		});
	});

	it('approves a label from an admin', async () => {
		const result = await evaluate({
			events: [labelEvent('labeled', 'admin', '2026-12-03T11:00:00Z')],
		});
		assert.equal(result.approved, true);
	});

	it('rejects a PR without the label', async () => {
		const result = await evaluate({ labels: ['Do Not Merge'] });
		assert.equal(result.approved, false);
		assert.match(result.reason, /no `visual:approved` label/);
	});

	it('approves a label from the PR author with write access', async () => {
		const result = await evaluate({
			events: [labelEvent('labeled', 'author', '2026-12-03T11:00:00Z')],
		});
		assert.deepEqual(result, { approved: true, login: 'author', at: '2026-12-03T11:00:00Z' });
	});

	it('rejects a label from a triage-only user', async () => {
		const result = await evaluate({
			events: [labelEvent('labeled', 'triager', '2026-12-03T11:00:00Z')],
		});
		assert.equal(result.approved, false);
		assert.match(result.reason, /needs write access/);
	});

	it('rejects a label added before the head commit was pushed', async () => {
		const result = await evaluate({
			events: [labelEvent('labeled', 'reviewer', '2026-12-03T09:00:00Z')],
		});
		assert.equal(result.approved, false);
		assert.match(result.reason, /before the last push/);
	});

	it('approves a label removed and added again after the push', async () => {
		const result = await evaluate({
			events: [
				labelEvent('labeled', 'reviewer', '2026-12-03T09:00:00Z'),
				labelEvent('unlabeled', 'reviewer', '2026-12-03T10:30:00Z'),
				labelEvent('labeled', 'reviewer', '2026-12-03T11:00:00Z'),
			],
		});
		assert.equal(result.approved, true);
	});

	it('reads the latest label event by time, not by position', async () => {
		const result = await evaluate({
			events: [
				labelEvent('labeled', 'reviewer', '2026-12-03T11:00:00Z'),
				labelEvent('labeled', 'triager', '2026-12-03T12:00:00Z'),
				labelEvent('labeled', 'admin', '2026-12-03T10:30:00Z'),
			],
		});
		assert.match(result.reason, /@triager has `read` access/);
	});

	it('ignores events of other labels', async () => {
		const result = await evaluate({
			events: [
				labelEvent('labeled', 'reviewer', '2026-12-03T11:00:00Z'),
				{ ...labelEvent('labeled', 'triager', '2026-12-03T12:00:00Z'), label: { name: 'other' } },
			],
		});
		assert.equal(result.approved, true);
	});

	it('rejects a label whose event has no actor', async () => {
		const result = await evaluate({
			events: [{ ...labelEvent('labeled', 'reviewer', '2026-12-03T11:00:00Z'), actor: null }],
		});
		assert.match(result.reason, /Cannot find who added the label/);
	});
});

describe('checkVisualApproval', () => {
	const HEAD_SHA = 'abc123';
	const run = (createdAt, headBranch, headRepo = 'n8n-io/n8n') => ({
		created_at: createdAt,
		head_branch: headBranch,
		head_repository: { full_name: headRepo },
	});
	const check = (runs) =>
		checkVisualApproval({
			owner: 'n8n-io',
			repo: 'n8n',
			prNumber: 42,
			headSha: HEAD_SHA,
			octokit: {
				paginate: async (method, params) => {
					if (method === 'listEvents') {
						return [labelEvent('labeled', 'reviewer', '2026-12-03T11:00:00Z')];
					}
					assert.deepEqual(params, {
						owner: 'n8n-io',
						repo: 'n8n',
						workflow_id: 'ci-pull-requests.yml',
						head_sha: HEAD_SHA,
						event: 'pull_request',
						per_page: 100,
					});
					return runs;
				},
				rest: {
					pulls: {
						get: async () => ({
							data: {
								labels: [{ name: APPROVAL_LABEL }],
								user: { login: 'author' },
								head: { ref: 'feature', repo: { full_name: 'n8n-io/n8n' } },
							},
						}),
					},
					issues: { listEvents: 'listEvents' },
					actions: { listWorkflowRuns: 'listWorkflowRuns' },
					repos: {
						getCollaboratorPermissionLevel: async () => ({ data: { permission: 'write' } }),
					},
				},
			},
		});

	it('takes the push time from the first CI run of this PR branch', async () => {
		const result = await check([
			run('2026-12-03T10:00:00Z', 'other-branch'),
			run('2026-12-03T12:00:00Z', 'feature'),
		]);
		assert.equal(result.approved, false);
		assert.match(result.reason, /before the last push/);
	});

	it('ignores a branch with the same name in a fork', async () => {
		const result = await check([
			run('2026-12-03T10:30:00Z', 'feature'),
			run('2026-12-03T12:00:00Z', 'feature', 'someone/n8n'),
		]);
		assert.equal(result.approved, true);
	});

	it('fails when no CI run of this PR branch exists', async () => {
		await assert.rejects(check([run('2026-12-03T10:00:00Z', 'other-branch')]), /Cannot find when/);
	});
});
