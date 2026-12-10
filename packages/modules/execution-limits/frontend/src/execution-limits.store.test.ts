import type { ExecutionLimitPolicyDto, ProjectExecutionLimitDto } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import * as api from './execution-limits.api';
import { useExecutionLimitsStore } from './execution-limits.store';

vi.mock('./execution-limits.api');

const client = vi.mocked(api);
const projectIds = ['project-1', 'project-2'];
const instanceLimit = { periodUnit: 'month', maxExecutions: 10_000 } as const;
const policy: ExecutionLimitPolicyDto = {
	id: 'policy-1',
	name: 'Standard',
	periodUnit: 'month',
	maxExecutions: 100,
	projectCount: 1,
};
const otherPolicy = { ...policy, id: 'policy-2', name: 'Standard team' };
const projectLimit: ProjectExecutionLimitDto = {
	source: 'policy',
	policyId: 'policy-1',
	policyName: 'Standard',
	periodUnit: 'month',
	maxExecutions: 100,
};
const scopePolicy = { policyId: 'policy-1', policyName: 'Standard' };

describe('useExecutionLimitsStore', () => {
	let context: ReturnType<typeof useRootStore>['restApiContext'];
	let store: ReturnType<typeof useExecutionLimitsStore>;

	beforeEach(() => {
		vi.resetAllMocks();
		const rootStore = useRootStore();
		rootStore.setPushRef('execution-limits-test');
		context = rootStore.restApiContext;
		store = useExecutionLimitsStore();
	});

	it('fetches and stores the current instance limit', async () => {
		client.getInstanceExecutionLimit.mockResolvedValue(instanceLimit);

		await expect(store.fetchInstanceLimit()).resolves.toEqual(instanceLimit);

		expect(client.getInstanceExecutionLimit).toHaveBeenCalledExactlyOnceWith(context);
		expect(store.instanceLimit).toEqual(instanceLimit);
	});

	it('stores the saved instance limit instead of the submitted value', async () => {
		const payload = { ...instanceLimit, maxExecutions: null };
		client.putInstanceExecutionLimit.mockResolvedValue(instanceLimit);

		await expect(store.updateInstanceLimit(payload)).resolves.toEqual(instanceLimit);

		expect(client.putInstanceExecutionLimit).toHaveBeenCalledExactlyOnceWith(context, payload);
		expect(store.instanceLimit).toEqual(instanceLimit);
	});

	it('replaces the policy list on a first-page request and updates its next cursor', async () => {
		store.policies = [otherPolicy];
		const result = { data: [policy], nextCursor: 'page-2' };
		client.listExecutionLimitPolicies.mockResolvedValue(result);

		await expect(store.fetchPolicies()).resolves.toEqual(result);

		expect(client.listExecutionLimitPolicies).toHaveBeenCalledExactlyOnceWith(context, undefined);
		expect(store.policies).toEqual([policy]);
		expect(store.policiesNextCursor).toBe('page-2');
	});

	it('appends a later page and clears the next cursor when no more pages remain', async () => {
		store.policies = [policy];
		store.policiesNextCursor = 'page-2';
		const query = { cursor: 'page-2', limit: 10 };
		const result = { data: [otherPolicy], nextCursor: null };
		client.listExecutionLimitPolicies.mockResolvedValue(result);

		await expect(store.fetchPolicies(query)).resolves.toEqual(result);

		expect(client.listExecutionLimitPolicies).toHaveBeenCalledExactlyOnceWith(context, query);
		expect(store.policies).toEqual([policy, otherPolicy]);
		expect(store.policiesNextCursor).toBeNull();
	});

	it('keeps the listed policies and clears the cursor when the final page is empty', async () => {
		store.policies = [policy];
		store.policiesNextCursor = 'last';
		client.listExecutionLimitPolicies.mockResolvedValue({ data: [], nextCursor: null });

		await expect(store.fetchPolicies({ cursor: 'last' })).resolves.toEqual({
			data: [],
			nextCursor: null,
		});

		expect(client.listExecutionLimitPolicies).toHaveBeenCalledExactlyOnceWith(context, {
			cursor: 'last',
		});
		expect(store.policies).toEqual([policy]);
		expect(store.policiesNextCursor).toBeNull();
	});

	it.each([true, false])(
		'refreshes fetched policy details in the list only if listed (%s)',
		async (listed) => {
			store.policies = listed ? [policy, otherPolicy] : [otherPolicy];
			const savedPolicy = { ...policy, name: 'Updated standard' };
			client.getExecutionLimitPolicy.mockResolvedValue(savedPolicy);

			await expect(store.fetchPolicy('policy-1')).resolves.toEqual(savedPolicy);

			expect(client.getExecutionLimitPolicy).toHaveBeenCalledExactlyOnceWith(context, 'policy-1');
			expect(store.policies).toEqual(listed ? [savedPolicy, otherPolicy] : [otherPolicy]);
		},
	);

	it('appends the created policy to the list', async () => {
		store.policies = [otherPolicy];
		const payload = { name: 'Standard', periodUnit: 'month', maxExecutions: 100 } as const;
		client.createExecutionLimitPolicy.mockResolvedValue(policy);

		await expect(store.createPolicy(payload)).resolves.toEqual(policy);

		expect(client.createExecutionLimitPolicy).toHaveBeenCalledExactlyOnceWith(context, payload);
		expect(store.policies).toEqual([otherPolicy, policy]);
	});

	it('replaces only the updated policy in the list', async () => {
		store.policies = [policy, otherPolicy];
		const payload = { maxExecutions: 1_000 };
		const savedPolicy = { ...policy, maxExecutions: 1_000 };
		client.updateExecutionLimitPolicy.mockResolvedValue(savedPolicy);

		await expect(store.updatePolicy('policy-1', payload)).resolves.toEqual(savedPolicy);

		expect(client.updateExecutionLimitPolicy).toHaveBeenCalledExactlyOnceWith(
			context,
			'policy-1',
			payload,
		);
		expect(store.policies).toEqual([savedPolicy, otherPolicy]);
	});

	it('removes only the deleted policy from the list', async () => {
		store.policies = [policy, otherPolicy];
		client.deleteExecutionLimitPolicy.mockResolvedValue(undefined);

		await store.deletePolicy('policy-1');

		expect(client.deleteExecutionLimitPolicy).toHaveBeenCalledExactlyOnceWith(context, 'policy-1');
		expect(store.policies).toEqual([otherPolicy]);
	});

	it('keeps the policy in the list if deletion fails', async () => {
		store.policies = [policy];
		client.deleteExecutionLimitPolicy.mockRejectedValue(new Error('Could not delete policy'));

		await expect(store.deletePolicy('policy-1')).rejects.toThrow('Could not delete policy');

		expect(store.policies).toEqual([policy]);
	});

	it('appends the duplicate and keeps the original policy', async () => {
		store.policies = [policy];
		const payload = { name: 'Standard team' };
		client.duplicateExecutionLimitPolicy.mockResolvedValue(otherPolicy);

		await expect(store.duplicatePolicy('policy-1', payload)).resolves.toEqual(otherPolicy);

		expect(client.duplicateExecutionLimitPolicy).toHaveBeenCalledExactlyOnceWith(
			context,
			'policy-1',
			payload,
		);
		expect(store.policies).toEqual([policy, otherPolicy]);
	});

	it('returns one page of assigned projects', async () => {
		const query = { cursor: 'page-2', limit: 10 };
		const result = { data: [{ id: 'project-1', name: 'Team project' }], nextCursor: null };
		client.listExecutionLimitPolicyProjects.mockResolvedValue(result);

		await expect(store.fetchPolicyProjects('policy-1', query)).resolves.toEqual(result);

		expect(client.listExecutionLimitPolicyProjects).toHaveBeenCalledExactlyOnceWith(
			context,
			'policy-1',
			query,
		);
	});

	it('returns an empty final page of assigned projects for a cursor-only request', async () => {
		client.listExecutionLimitPolicyProjects.mockResolvedValue({ data: [], nextCursor: null });

		await expect(store.fetchPolicyProjects('policy-1', { cursor: 'last' })).resolves.toEqual({
			data: [],
			nextCursor: null,
		});

		expect(client.listExecutionLimitPolicyProjects).toHaveBeenCalledExactlyOnceWith(
			context,
			'policy-1',
			{ cursor: 'last' },
		);
	});

	it('assigns only the selected projects to the named policy', async () => {
		await store.assignPolicyProjects('policy-1', projectIds);

		expect(client.assignExecutionLimitPolicyProjects).toHaveBeenCalledExactlyOnceWith(
			context,
			'policy-1',
			{ projectIds },
		);
	});

	it('unassigns only the selected projects from the named policy', async () => {
		await store.unassignPolicyProjects('policy-1', projectIds);

		expect(client.unassignExecutionLimitPolicyProjects).toHaveBeenCalledExactlyOnceWith(
			context,
			'policy-1',
			projectIds,
		);
	});

	it('returns the effective execution limit of the requested project', async () => {
		client.getProjectExecutionLimit.mockResolvedValue(projectLimit);

		await expect(store.fetchProjectLimit('project-1')).resolves.toEqual(projectLimit);

		expect(client.getProjectExecutionLimit).toHaveBeenCalledExactlyOnceWith(context, 'project-1');
	});

	it('returns the saved project execution limit after assigning a policy', async () => {
		const payload = { source: 'policy', policyId: 'policy-1' } as const;
		client.putProjectExecutionLimit.mockResolvedValue(projectLimit);

		await expect(store.updateProjectLimit('project-1', payload)).resolves.toEqual(projectLimit);

		expect(client.putProjectExecutionLimit).toHaveBeenCalledExactlyOnceWith(
			context,
			'project-1',
			payload,
		);
	});

	it('deletes the execution limit of the requested project', async () => {
		await store.deleteProjectLimit('project-1');

		expect(client.deleteProjectExecutionLimit).toHaveBeenCalledExactlyOnceWith(
			context,
			'project-1',
		);
	});

	it('returns the policy for the requested scope', async () => {
		client.getExecutionLimitScopePolicy.mockResolvedValue(scopePolicy);

		await expect(store.fetchScopePolicy('newProjects')).resolves.toEqual(scopePolicy);

		expect(client.getExecutionLimitScopePolicy).toHaveBeenCalledExactlyOnceWith(
			context,
			'newProjects',
		);
	});

	it('returns the saved policy after updating the requested scope', async () => {
		const payload = { policyId: 'policy-1' };
		client.putExecutionLimitScopePolicy.mockResolvedValue(scopePolicy);

		await expect(store.updateScopePolicy('newProjects', payload)).resolves.toEqual(scopePolicy);

		expect(client.putExecutionLimitScopePolicy).toHaveBeenCalledExactlyOnceWith(
			context,
			'newProjects',
			payload,
		);
	});
});
