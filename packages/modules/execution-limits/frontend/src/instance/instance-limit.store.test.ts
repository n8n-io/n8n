import type { InstanceExecutionLimitDto, PutInstanceExecutionLimitDto } from '@n8n/api-types';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useInstanceLimitStore } from './instance-limit.store';

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/rest-api-client')>()),
	makeRestApiRequest: vi.fn(),
}));

const storedLimit: InstanceExecutionLimitDto = { periodUnit: 'month', maxExecutions: 1000 };
const body: PutInstanceExecutionLimitDto = { periodUnit: 'week', maxExecutions: 500 };
const savedLimit: InstanceExecutionLimitDto = { periodUnit: 'week', maxExecutions: 400 };

describe('useInstanceLimitStore', () => {
	beforeEach(() => {
		vi.mocked(makeRestApiRequest).mockReset();
	});

	it('reads the instance limit and stores the response', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce(storedLimit);
		const store = useInstanceLimitStore();

		expect(store.instanceLimit).toBeNull();

		await store.fetchInstanceLimit();

		expect(makeRestApiRequest).toHaveBeenCalledExactlyOnceWith(
			useRootStore().restApiContext,
			'GET',
			'/execution-limits/instance',
		);
		expect(store.instanceLimit).toEqual(storedLimit);
	});

	it('saves the body and stores the response', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce(savedLimit);
		const store = useInstanceLimitStore();

		await store.updateInstanceLimit(body);

		expect(makeRestApiRequest).toHaveBeenCalledExactlyOnceWith(
			useRootStore().restApiContext,
			'PUT',
			'/execution-limits/instance',
			body,
		);
		expect(store.instanceLimit).toEqual(savedLimit);
	});

	it.each([{ action: 'fetchInstanceLimit' as const }, { action: 'updateInstanceLimit' as const }])(
		'throws and keeps the previous instance limit if $action fails',
		async ({ action }) => {
			const error = new Error('Request failed');
			vi.mocked(makeRestApiRequest).mockResolvedValueOnce(storedLimit).mockRejectedValueOnce(error);
			const store = useInstanceLimitStore();
			await store.fetchInstanceLimit();

			await expect(store[action](body)).rejects.toBe(error);

			expect(store.instanceLimit).toEqual(storedLimit);
		},
	);
});
