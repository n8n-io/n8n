import { describe, it, expect } from 'vitest';

import { ApiError } from '../client';
import { toPackagesError } from '../commands/package/package-error';

describe('toPackagesError', () => {
	it.each([409, 500])('shows completed Preference results after HTTP %i', (status) => {
		const details = {
			preferences: [
				{ id: 'preference-id', scope: 'project', projectId: 'team', status: 'created' },
			],
			counts: { preferences: { created: 1, updated: 0, removed: 0, skipped: 0 } },
			...(status === 409 ? { issues: [{ type: 'preference-conflict', kind: 'conflict' }] } : {}),
		};
		const result = toPackagesError(new ApiError(status, 'Import failed', undefined, details));
		if (!(result instanceof ApiError)) throw new Error('Expected an API error');
		expect(result.details).toBe(details);
		expect(result.statusCode).toBe(status);
		expect(result.hint).toContain('changes remain saved');
		expect(result.hint).toContain('created: preference-id (project team)');
		expect(result.hint).toContain('"created":1');
		if (status === 409) expect(result.hint).toContain('Blocking issues:');
	});

	it('omits completed results when no Preference result is available', () => {
		const error = new ApiError(500, 'Import failed', undefined, {
			preferences: [],
			counts: { preferences: { created: 0, updated: 0, removed: 0, skipped: 0 } },
		});
		expect(toPackagesError(error)).toBe(error);
		expect(error.hint).toBeUndefined();
	});

	it('explains Skill conflicts and preserves the original guidance and saved results', () => {
		const details = {
			issues: [{ type: 'skill-conflict', skillId: 'guide', message: 'The name is already used.' }],
			skills: [{ skillId: 'saved-skill', status: 'created' }],
			counts: { skills: { created: 1 } },
		};
		const result = toPackagesError(
			new ApiError(409, 'Import blocked', 'Review the selection.', details),
		);
		expect(result).toMatchObject({
			details,
			hint: expect.stringContaining('Skill guide: The name is already used.'),
		});
		expect(result).toMatchObject({ hint: expect.stringContaining('Review the selection.') });
		expect(result).toMatchObject({ hint: expect.stringContaining('saved-skill') });
	});

	it('shows saved Skill IDs, statuses, and counts when no blocking issues exist', () => {
		const details = {
			issues: [],
			skills: [{ skillId: 'saved-skill', status: 'created' }],
			counts: { skills: { created: 1 } },
		};
		const error = toPackagesError(new ApiError(500, 'Import failed', undefined, details));
		expect(error).toMatchObject({
			statusCode: 500,
			message: 'Import failed',
			details,
			hint: expect.stringContaining('saved-skill'),
		});
		expect(error).toMatchObject({ hint: expect.stringContaining('"created": 1') });
	});
	it('explains Agent blockers and retains their structured details', () => {
		const details = {
			issues: [
				{
					type: 'agent-conflict',
					kind: 'task-id',
					sourceAgentId: 'agent',
					sourceTaskId: 'task',
					projectId: 'project',
					targetIds: ['first', 'second'],
				},
				{
					type: 'agent-invalid',
					sourceAgentId: 'agent',
					path: 'config.model',
					message: 'Invalid model',
				},
				{
					type: 'agent-dependency-unresolved',
					sourceAgentId: 'agent',
					projectId: 'project',
					dependencyType: 'workflow',
					referenceId: 'tool',
					path: 'config.workflows[0]',
					reason: 'inaccessible',
				},
				{
					type: 'agent-policy-violation',
					sourceAgentId: 'agent',
					name: 'Reviewer',
					violations: [{ message: 'Model is not allowed' }],
				},
				{
					type: 'credential-unresolved',
					kind: 'missing',
					sourceId: 'credential',
					usedBy: [
						{ kind: 'agent', id: 'agent' },
						{ kind: 'workflow', id: 'workflow' },
					],
				},
				{ type: 'future-issue', reason: 'Retain this detail' },
			],
		};
		const error = toPackagesError(new ApiError(422, 'Import blocked', undefined, details));
		expect(error).toBeInstanceOf(ApiError);
		if (!(error instanceof ApiError)) throw new Error('Expected an API error');
		expect(error.details).toBe(details);
		expect(error.hint).toContain(
			'Agent agent, task task conflicts in project project (task-id; targets: first, second)',
		);
		expect(error.hint).toContain('Agent agent at config.model: Invalid model');
		expect(error.hint).toContain('workflow tool is inaccessible at config.workflows[0]');
		expect(error.hint).toContain(
			'Agent "Reviewer" (agent) refused by policy: Model is not allowed',
		);
		expect(error.hint).toContain('used by agent agent, workflow workflow');
		expect(error.hint).toContain('{"type":"future-issue","reason":"Retain this detail"}');
	});

	it.each([
		{
			title: 'a workflow that is selected for both import and deletion',
			issue: {
				type: 'workflow-removal-conflict',
				sourceWorkflowId: 'source',
				workflowId: 'target',
				projectId: 'P1',
			},
			expected:
				'Workflow target (source source) in project P1 is selected for both import and deletion. Remove it from one selection.',
		},
		{
			title: 'a forbidden workflow removal',
			issue: {
				type: 'workflow-removal-forbidden',
				workflowId: 'w1',
				name: 'Flow',
				projectId: 'P1',
			},
			expected:
				'workflow "Flow" (w1) in project P1 could not be removed — not in the package or selected for deletion, and you lack permission',
		},
		{
			title: 'a data table schema mismatch, with what overwrite would change',
			issue: {
				type: 'data-table-unresolved',
				kind: 'schema-incompatible',
				sourceId: 'dt1',
				name: 'First',
				missingColumns: ['BaaId'],
				typeMismatches: [],
				overwriteChanges: [
					{ kind: 'remove-column', column: 'note', type: 'string', destructive: true },
					{ kind: 'rename-column', from: 'mail', to: 'email', destructive: false },
					{ kind: 'add-column', column: 'BaaId', type: 'string', destructive: false },
				],
				usedBy: [{ kind: 'workflow', id: 'wf1' }],
			},
			expected:
				'data table "First" (dt1) does not match the package schema (missing columns: BaaId), used by workflow wf1\n' +
				'      --data-table-schema-conflict-policy=overwrite would: remove column note (values removed), rename column mail to email, add column BaaId',
		},
		{
			title: 'a data table rename to a name that another table has',
			issue: {
				type: 'data-table-unresolved',
				kind: 'name-conflict',
				sourceId: 'orders1',
				name: 'Sales',
				currentName: 'Orders',
				conflictingTableId: 'sales1',
				usedBy: [{ kind: 'workflow', id: 'wf1' }],
			},
			expected:
				'data table "Orders" (orders1) cannot be renamed to "Sales": the name is also used by table sales1, used by workflow wf1',
		},
		{
			title: 'a workflow that already exists',
			issue: {
				type: 'workflow-conflict',
				name: 'Flow',
				sourceWorkflowId: 's1',
				existingWorkflowId: 'e1',
			},
			expected: 'workflow "Flow" (source s1) already exists as e1',
		},
		{
			title: 'a project that already exists',
			issue: { type: 'project-conflict', kind: 'fail-policy', sourceProjectId: 'P1', name: 'brie' },
			expected: 'project "brie" (source P1) already exists on this instance',
		},
		{
			title: 'an unresolved credential',
			issue: {
				type: 'credential-unresolved',
				kind: 'not_found',
				sourceId: 'c1',
				usedBy: [
					{ kind: 'workflow', id: 'w1' },
					{ kind: 'workflow', id: 'w2' },
				],
			},
			expected: 'credential c1 unresolved (not_found), used by workflow w1, workflow w2',
		},
		{
			title: 'a credential that policy refuses, with every violation',
			issue: {
				type: 'credential-policy-violation',
				sourceId: 'c1',
				name: 'Prod GitHub',
				credentialType: 'githubApi',
				usedBy: [
					{ kind: 'workflow', id: 'w1' },
					{ kind: 'agent', id: 'a1' },
				],
				violations: [
					{ kind: 'k', checkId: 'a', message: 'GitHub API is not allowed' },
					{ kind: 'k', checkId: 'b', message: 'Second reason' },
				],
			},
			expected:
				'credential "Prod GitHub" (c1, githubApi) refused by policy: GitHub API is not allowed; Second reason, used by workflow w1, agent a1',
		},
		{
			title: 'a refused credential without a name, by its source ID',
			issue: {
				type: 'credential-policy-violation',
				sourceId: 'c1',
				credentialType: 'githubApi',
				usedBy: [{ kind: 'workflow', id: 'w1' }],
				violations: [{ kind: 'k', checkId: 'a', message: 'Not allowed' }],
			},
			expected:
				'credential "c1" (c1, githubApi) refused by policy: Not allowed, used by workflow w1',
		},
		{
			title: 'the matched credential whose update policy refuses',
			issue: {
				type: 'credential-policy-violation',
				sourceId: 'c1',
				targetId: 't1',
				name: 'Prod GitHub',
				credentialType: 'githubApi',
				usedBy: [{ kind: 'workflow', id: 'w1' }],
				violations: [{ kind: 'k', checkId: 'a', message: 'Not allowed' }],
			},
			expected:
				'update of credential t1 (githubApi) from package credential "Prod GitHub" (c1) refused by policy: Not allowed, used by workflow w1',
		},
		{
			title: 'an unresolved variable',
			issue: {
				type: 'variable-unresolved',
				name: 'var1',
				usedBy: [
					{ kind: 'workflow', id: 'shared' },
					{ kind: 'agent', id: 'shared' },
				],
			},
			expected: 'variable "var1" unresolved, used by workflow shared, agent shared',
		},
		{
			title: 'a different value of a project variable',
			issue: {
				type: 'variable-conflict',
				name: 'API_URL',
				projectId: 'p1',
				usedBy: [{ kind: 'workflow', id: 'w1' }],
			},
			expected: 'variable "API_URL" in project p1 holds a different value, used by workflow w1',
		},
		{
			title: 'a different value of a global variable',
			issue: {
				type: 'variable-conflict',
				name: 'DB_URL',
				usedBy: [{ kind: 'workflow', id: 'w2' }],
			},
			expected:
				'variable "DB_URL" in the global scope holds a different value, used by workflow w2',
		},
		{
			title: 'a credential that differs from the package',
			issue: {
				type: 'credential-conflict',
				kind: 'differs',
				targetId: 'c1',
				sourceIds: ['s1'],
				name: 'GitHub',
				usedBy: [{ kind: 'workflow', id: 'w1' }],
			},
			expected: 'credential "GitHub" (c1) differs from package credential s1, used by workflow w1',
		},
		{
			title: 'a credential that receives different values from the package',
			issue: {
				type: 'credential-conflict',
				kind: 'divergent',
				targetId: 'c2',
				sourceIds: ['s2', 's3'],
				name: 'Slack',
				usedBy: [
					{ kind: 'workflow', id: 'w2' },
					{ kind: 'agent', id: 'a1' },
				],
			},
			expected:
				'credential "Slack" (c2) receives different values from package credentials s2, s3, used by workflow w2, agent a1',
		},
		{
			title: 'a forbidden credential update',
			issue: {
				type: 'credential-update-forbidden',
				targetId: 'c1',
				sourceIds: ['s1'],
				name: 'GitHub',
				usedBy: [{ kind: 'workflow', id: 'w1' }],
			},
			expected:
				'credential "GitHub" (c1) matches package credential s1, but you lack permission to update it. Use keep-existing or ask its owner. Used by workflow w1',
		},
		{
			title: 'a reached variable limit',
			issue: {
				type: 'variable-limit-exceeded',
				limit: 5,
				remaining: 1,
				requested: 3,
				names: ['API_URL', 'DB_URL', 'TOKEN'],
				usedBy: [
					{ kind: 'workflow', id: 'w1' },
					{ kind: 'workflow', id: 'w2' },
				],
			},
			expected:
				'variable limit reached: 3 new variable(s) (API_URL, DB_URL, TOKEN) with 1 of 5 remaining, used by workflow w1, workflow w2',
		},
		{
			title: 'a tag that has another name on the instance',
			issue: {
				type: 'tag-unresolved',
				kind: 'rename-drift',
				sourceId: 't1',
				name: 'prod',
				existingName: 'production',
				usedBy: [{ kind: 'workflow', id: 'w1' }],
			},
			expected: 'tag "prod" (t1) unresolved (rename-drift), used by workflow w1',
		},
		{
			title: 'a tag that the user cannot create',
			issue: {
				type: 'tag-unresolved',
				kind: 'permission-denied',
				missingScope: 'tag:create',
				usedBy: [{ kind: 'workflow', id: 'w2' }],
			},
			expected: 'tag import requires the tag:create scope, needed by workflow w2',
		},
	])('explains $title', ({ issue, expected }) => {
		const result = toPackagesError(
			new ApiError(422, 'Import blocked', undefined, { issues: [issue] }),
		);

		expect((result as ApiError).hint).toBe(`Blocking issues:\n  - ${expected}`);
	});

	it('returns non-ApiError values unchanged', () => {
		const error = new Error('boom');
		expect(toPackagesError(error)).toBe(error);
	});

	it('leaves other ApiErrors without issue details unchanged', () => {
		const error = new ApiError(400, 'Bad request');
		expect(toPackagesError(error)).toBe(error);
	});
});
