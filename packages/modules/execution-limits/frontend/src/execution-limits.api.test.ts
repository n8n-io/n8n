import { makeRestApiRequest } from '@n8n/rest-api-client';
import * as api from './execution-limits.api';

vi.mock('@n8n/rest-api-client', () => ({ makeRestApiRequest: vi.fn() }));

const request = vi.mocked(makeRestApiRequest);
const context = { baseUrl: '/rest', pushRef: 'push-ref' };
const policyId = 'policy/#?';
const projectId = 'project/#?';
const projectIds = ['project-1', 'project-2'];
const query = { limit: 10, cursor: 'next' };
const limit = { periodUnit: 'month', maxExecutions: 100 } as const;
const newPolicy = { name: 'Standard', ...limit };
const changedPolicy = { maxExecutions: 200 };
const duplicate = { name: 'Standard copy' };
const scopePolicy = { policyId: 'new-policy' };

describe('execution-limits.api', () => {
	beforeEach(() => {
		request.mockReset();
	});

	it.each([
		{
			name: 'getInstanceExecutionLimit',
			run: async () => await api.getInstanceExecutionLimit(context),
			requestArgs: ['GET', '/execution-limits/instance'],
		},
		{
			name: 'putInstanceExecutionLimit',
			run: async () => await api.putInstanceExecutionLimit(context, limit),
			requestArgs: ['PUT', '/execution-limits/instance', limit],
		},
		{
			name: 'listExecutionLimitPolicies without pagination',
			run: async () => await api.listExecutionLimitPolicies(context),
			requestArgs: ['GET', '/execution-limits/policies'],
		},
		{
			name: 'listExecutionLimitPolicies with pagination',
			run: async () => await api.listExecutionLimitPolicies(context, query),
			requestArgs: ['GET', '/execution-limits/policies', query],
		},
		{
			name: 'createExecutionLimitPolicy',
			run: async () => await api.createExecutionLimitPolicy(context, newPolicy),
			requestArgs: ['POST', '/execution-limits/policies', newPolicy],
		},
		{
			name: 'getExecutionLimitPolicy',
			run: async () => await api.getExecutionLimitPolicy(context, policyId),
			requestArgs: ['GET', '/execution-limits/policies/policy%2F%23%3F'],
		},
		{
			name: 'updateExecutionLimitPolicy',
			run: async () => await api.updateExecutionLimitPolicy(context, policyId, changedPolicy),
			requestArgs: ['PATCH', '/execution-limits/policies/policy%2F%23%3F', changedPolicy],
		},
		{
			name: 'deleteExecutionLimitPolicy',
			run: async () => await api.deleteExecutionLimitPolicy(context, policyId),
			requestArgs: ['DELETE', '/execution-limits/policies/policy%2F%23%3F'],
		},
		{
			name: 'duplicateExecutionLimitPolicy',
			run: async () => await api.duplicateExecutionLimitPolicy(context, policyId, duplicate),
			requestArgs: ['POST', '/execution-limits/policies/policy%2F%23%3F/duplicate', duplicate],
		},
		{
			name: 'listExecutionLimitPolicyProjects without pagination',
			run: async () => await api.listExecutionLimitPolicyProjects(context, policyId),
			requestArgs: ['GET', '/execution-limits/policies/policy%2F%23%3F/projects'],
		},
		{
			name: 'listExecutionLimitPolicyProjects with pagination',
			run: async () => await api.listExecutionLimitPolicyProjects(context, policyId, query),
			requestArgs: ['GET', '/execution-limits/policies/policy%2F%23%3F/projects', query],
		},
		{
			name: 'assignExecutionLimitPolicyProjects',
			run: async () =>
				await api.assignExecutionLimitPolicyProjects(context, policyId, { projectIds }),
			requestArgs: ['POST', '/execution-limits/policies/policy%2F%23%3F/projects', { projectIds }],
		},
		{
			name: 'unassignExecutionLimitPolicyProjects with comma-separated project IDs',
			run: async () =>
				await api.unassignExecutionLimitPolicyProjects(context, policyId, projectIds),
			requestArgs: [
				'DELETE',
				'/execution-limits/policies/policy%2F%23%3F/projects',
				{ projectIds: 'project-1,project-2' },
			],
		},
		{
			name: 'getProjectExecutionLimit',
			run: async () => await api.getProjectExecutionLimit(context, projectId),
			requestArgs: ['GET', '/execution-limits/projects/project%2F%23%3F'],
		},
		{
			name: 'putProjectExecutionLimit',
			run: async () =>
				await api.putProjectExecutionLimit(context, projectId, { source: 'project', ...limit }),
			requestArgs: [
				'PUT',
				'/execution-limits/projects/project%2F%23%3F',
				{ source: 'project', ...limit },
			],
		},
		{
			name: 'deleteProjectExecutionLimit',
			run: async () => await api.deleteProjectExecutionLimit(context, projectId),
			requestArgs: ['DELETE', '/execution-limits/projects/project%2F%23%3F'],
		},
		{
			name: 'getExecutionLimitScopePolicy',
			run: async () => await api.getExecutionLimitScopePolicy(context, 'newProjects'),
			requestArgs: ['GET', '/execution-limits/scopes/newProjects'],
		},
		{
			name: 'putExecutionLimitScopePolicy',
			run: async () => await api.putExecutionLimitScopePolicy(context, 'newProjects', scopePolicy),
			requestArgs: ['PUT', '/execution-limits/scopes/newProjects', scopePolicy],
		},
	])('sends the expected REST request for $name', async ({ run, requestArgs }) => {
		await run();

		expect(request).toHaveBeenCalledExactlyOnceWith(context, ...requestArgs);
	});

	it.each([
		{
			path: '/execution-limits/policies',
			fetchPage: async () => await api.listExecutionLimitPolicies(context, { cursor: 'last' }),
		},
		{
			path: '/execution-limits/policies/policy%2F%23%3F/projects',
			fetchPage: async () =>
				await api.listExecutionLimitPolicyProjects(context, policyId, { cursor: 'last' }),
		},
	])(
		'returns an empty final page for a cursor-only request to $path',
		async ({ path, fetchPage }) => {
			request.mockResolvedValue({ data: [], nextCursor: null });

			await expect(fetchPage()).resolves.toEqual({ data: [], nextCursor: null });

			expect(request).toHaveBeenCalledExactlyOnceWith(context, 'GET', path, { cursor: 'last' });
		},
	);

	it('does not send a request to unassign an empty list of projects', async () => {
		await api.unassignExecutionLimitPolicyProjects(context, policyId, []);

		expect(request).not.toHaveBeenCalled();
	});
});
