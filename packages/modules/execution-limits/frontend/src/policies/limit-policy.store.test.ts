import type { ExecutionLimitPolicyDto, ExecutionLimitPolicyListDto } from '@n8n/api-types';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useLimitPolicyStore } from './limit-policy.store';

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/rest-api-client')>()),
	makeRestApiRequest: vi.fn(),
}));

function policy(id: string): ExecutionLimitPolicyDto {
	return {
		id,
		name: `Policy ${id}`,
		description: null,
		periodUnit: 'month',
		maxExecutions: 1000,
		projectCount: 1,
		scopes: [],
	};
}

const firstPage: ExecutionLimitPolicyListDto = {
	data: [policy('1'), policy('2')],
	nextCursor: 'c1',
};
const nextPage: ExecutionLimitPolicyListDto = { data: [policy('3')], nextCursor: 'c2' };
const lastPage: ExecutionLimitPolicyListDto = { data: [policy('4')], nextCursor: null };

describe('useLimitPolicyStore', () => {
	beforeEach(() => {
		vi.mocked(makeRestApiRequest).mockReset();
	});

	it('reads the first page and replaces the policies and the cursor', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce(firstPage).mockResolvedValueOnce(lastPage);
		const store = useLimitPolicyStore();

		await store.fetchPolicies();
		await store.fetchPolicies();

		expect(makeRestApiRequest).toHaveBeenLastCalledWith(
			useRootStore().restApiContext,
			'GET',
			'/execution-limits/policies',
			undefined,
		);
		expect(store.policies).toEqual(lastPage.data);
		expect(store.nextCursor).toBeNull();
	});

	it('appends the next page and sends the cursor', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce(firstPage).mockResolvedValueOnce(nextPage);
		const store = useLimitPolicyStore();
		await store.fetchPolicies();

		await store.fetchMorePolicies();

		expect(makeRestApiRequest).toHaveBeenLastCalledWith(
			useRootStore().restApiContext,
			'GET',
			'/execution-limits/policies',
			{ cursor: 'c1' },
		);
		expect(store.policies).toEqual([...firstPage.data, ...nextPage.data]);
		expect(store.nextCursor).toBe('c2');
	});

	it('skips a policy that is already loaded when the next page overlaps', async () => {
		const overlapPage: ExecutionLimitPolicyListDto = {
			data: [policy('2'), policy('3')],
			nextCursor: null,
		};
		vi.mocked(makeRestApiRequest)
			.mockResolvedValueOnce(firstPage)
			.mockResolvedValueOnce(overlapPage);
		const store = useLimitPolicyStore();
		await store.fetchPolicies();

		await store.fetchMorePolicies();

		expect(store.policies).toEqual([policy('1'), policy('2'), policy('3')]);
	});

	it('sends no request to load more when nextCursor is null', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce(lastPage);
		const store = useLimitPolicyStore();
		await store.fetchPolicies();

		await store.fetchMorePolicies();

		expect(makeRestApiRequest).toHaveBeenCalledOnce();
		expect(store.policies).toEqual(lastPage.data);
	});

	it.each([{ action: 'fetchPolicies' as const }, { action: 'fetchMorePolicies' as const }])(
		'throws and keeps the previous policies if $action fails',
		async ({ action }) => {
			const error = new Error('Request failed');
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce(firstPage).mockRejectedValueOnce(error);
			const store = useLimitPolicyStore();
			await store.fetchPolicies();

			await expect(store[action]()).rejects.toBe(error);

			expect(store.policies).toEqual(firstPage.data);
			expect(store.nextCursor).toBe('c1');
		},
	);

	it('drops a next page that arrives after a refresh started', async () => {
		let resolveNextPage: (page: ExecutionLimitPolicyListDto) => void = () => {};
		const refreshedPage: ExecutionLimitPolicyListDto = { data: [policy('5')], nextCursor: 'c9' };
		vi.mocked(makeRestApiRequest)
			.mockResolvedValueOnce(firstPage)
			.mockReturnValueOnce(new Promise((resolve) => (resolveNextPage = resolve)))
			.mockResolvedValueOnce(refreshedPage);
		const store = useLimitPolicyStore();
		await store.fetchPolicies();

		const loadMore = store.fetchMorePolicies();
		await store.fetchPolicies();
		resolveNextPage(nextPage);
		await loadMore;

		expect(store.policies).toEqual(refreshedPage.data);
		expect(store.nextCursor).toBe('c9');
	});

	it('sends no next page request while the first page reloads', async () => {
		let resolveRefresh: (page: ExecutionLimitPolicyListDto) => void = () => {};
		vi.mocked(makeRestApiRequest)
			.mockResolvedValueOnce(firstPage)
			.mockReturnValueOnce(new Promise((resolve) => (resolveRefresh = resolve)));
		const store = useLimitPolicyStore();
		await store.fetchPolicies();

		const refresh = store.fetchPolicies();
		await store.fetchMorePolicies();
		resolveRefresh(firstPage);
		await refresh;

		expect(makeRestApiRequest).toHaveBeenCalledTimes(2);
		expect(store.policies).toEqual(firstPage.data);
	});

	describe('fetchPolicy', () => {
		it('clears the previous policy at the start and throws when the request fails', async () => {
			const error = new Error('Request failed');
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce(policy('1')).mockRejectedValueOnce(error);
			const store = useLimitPolicyStore();
			await store.fetchPolicy('1');

			await expect(store.fetchPolicy('2')).rejects.toBe(error);

			expect(store.currentPolicy).toBeNull();
		});

		it('drops a policy that arrives after a fetch of another policy started', async () => {
			let resolveFirst: (value: ExecutionLimitPolicyDto) => void = () => {};
			vi.mocked(makeRestApiRequest)
				.mockReturnValueOnce(new Promise((resolve) => (resolveFirst = resolve)))
				.mockResolvedValueOnce(policy('2'));
			const store = useLimitPolicyStore();

			const first = store.fetchPolicy('1');
			await store.fetchPolicy('2');
			resolveFirst(policy('1'));
			await first;

			expect(store.currentPolicy).toEqual(policy('2'));
		});
	});

	describe('updatePolicy', () => {
		const updated = { ...policy('2'), periodUnit: 'week' as const, maxExecutions: 500 };

		it('sends the changes and replaces the current policy and the policy in the list', async () => {
			vi.mocked(makeRestApiRequest)
				.mockResolvedValueOnce(firstPage)
				.mockResolvedValueOnce(policy('2'))
				.mockResolvedValueOnce(updated);
			const store = useLimitPolicyStore();
			await store.fetchPolicies();
			await store.fetchPolicy('2');

			await store.updatePolicy('2', { periodUnit: 'week', maxExecutions: 500 });

			expect(makeRestApiRequest).toHaveBeenLastCalledWith(
				useRootStore().restApiContext,
				'PATCH',
				'/execution-limits/policies/2',
				{ periodUnit: 'week', maxExecutions: 500 },
			);
			expect(store.currentPolicy).toEqual(updated);
			expect(store.policies).toEqual([policy('1'), updated]);
		});

		it('updates only the list when another policy opened before the save finished', async () => {
			vi.mocked(makeRestApiRequest)
				.mockResolvedValueOnce(firstPage)
				.mockResolvedValueOnce(policy('1'))
				.mockResolvedValueOnce(updated);
			const store = useLimitPolicyStore();
			await store.fetchPolicies();
			await store.fetchPolicy('1');

			await store.updatePolicy('2', { periodUnit: 'week', maxExecutions: 500 });

			expect(store.currentPolicy).toEqual(policy('1'));
			expect(store.policies).toEqual([policy('1'), updated]);
		});
	});

	describe('createPolicy', () => {
		const body = { name: 'Policy 5', periodUnit: 'month' as const, maxExecutions: null };

		it('sends the policy, adds it to the list and returns it', async () => {
			const created = { ...policy('5'), maxExecutions: null, projectCount: 0 };
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce(firstPage).mockResolvedValueOnce(created);
			const store = useLimitPolicyStore();
			await store.fetchPolicies();

			const result = await store.createPolicy(body);

			expect(makeRestApiRequest).toHaveBeenLastCalledWith(
				useRootStore().restApiContext,
				'POST',
				'/execution-limits/policies',
				body,
			);
			expect(result).toEqual(created);
			expect(store.policies).toEqual([policy('1'), policy('2'), created]);
		});

		it('throws and keeps the list when the request fails', async () => {
			const error = new Error('Conflict');
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce(firstPage).mockRejectedValueOnce(error);
			const store = useLimitPolicyStore();
			await store.fetchPolicies();

			await expect(store.createPolicy(body)).rejects.toThrow(error);
			expect(store.policies).toEqual(firstPage.data);
		});
	});

	describe('duplicatePolicy', () => {
		it('sends the name of the copy and adds the copy to the list', async () => {
			const copy = { ...policy('5'), name: 'Policy 2 copy', projectCount: 0 };
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce(firstPage).mockResolvedValueOnce(copy);
			const store = useLimitPolicyStore();
			await store.fetchPolicies();

			const result = await store.duplicatePolicy('2', { name: 'Policy 2 copy' });

			expect(makeRestApiRequest).toHaveBeenLastCalledWith(
				useRootStore().restApiContext,
				'POST',
				'/execution-limits/policies/2/duplicate',
				{ name: 'Policy 2 copy' },
			);
			expect(result).toEqual(copy);
			expect(store.policies).toEqual([policy('1'), policy('2'), copy]);
		});
	});

	describe('deletePolicy', () => {
		it('removes the open policy from the list and clears the current policy', async () => {
			vi.mocked(makeRestApiRequest)
				.mockResolvedValueOnce(firstPage)
				.mockResolvedValueOnce(policy('2'))
				.mockResolvedValueOnce(undefined);
			const store = useLimitPolicyStore();
			await store.fetchPolicies();
			await store.fetchPolicy('2');

			await store.deletePolicy('2');

			expect(makeRestApiRequest).toHaveBeenLastCalledWith(
				useRootStore().restApiContext,
				'DELETE',
				'/execution-limits/policies/2',
			);
			expect(store.policies).toEqual([policy('1')]);
			expect(store.currentPolicy).toBeNull();
		});
	});
});
