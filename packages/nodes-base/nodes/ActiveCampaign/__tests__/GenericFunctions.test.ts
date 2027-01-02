import type { IExecuteFunctions } from 'n8n-workflow';
import { requestPath } from 'n8n-workflow';
import type { Mocked } from 'vitest';

import { activeCampaignApiRequest, activeCampaignApiRequestAllItems } from '../GenericFunctions';

describe('ActiveCampaign GenericFunctions', () => {
	const requestWithAuthentication = vi.fn();

	const executeFunctions = {
		getCredentials: vi.fn(),
		getNode: vi.fn(),
		helpers: { requestWithAuthentication },
	} as unknown as Mocked<IExecuteFunctions>;

	beforeEach(() => {
		vi.clearAllMocks();
		requestWithAuthentication.mockResolvedValue({});
		executeFunctions.getCredentials.mockResolvedValue({
			apiUrl: 'https://n8n-test.api-us1.com',
		});
	});

	it('should encode path values as a single segment', async () => {
		const contactId = '101/notes?x=1';

		await activeCampaignApiRequest.call(
			executeFunctions,
			'GET',
			requestPath`/api/3/contacts/${contactId}`,
			{},
		);

		const [, options] = requestWithAuthentication.mock.calls[0];
		expect(String(options.uri)).toBe(
			'https://n8n-test.api-us1.com/api/3/contacts/101%2Fnotes%3Fx=1',
		);
	});

	describe('activeCampaignApiRequestAllItems', () => {
		it('should return the raw response and terminate on a single page when Simplify is off', async () => {
			const page = {
				contacts: [{ id: '1' }, { id: '2' }, { id: '3' }],
				meta: { total: '3' },
			};
			let calls = 0;
			requestWithAuthentication.mockImplementation(async () => {
				calls += 1;
				if (calls > 5) {
					throw new Error('Infinite pagination loop');
				}
				return page;
			});

			const result = await activeCampaignApiRequestAllItems.call(
				executeFunctions,
				'GET',
				requestPath`/api/3/contacts`,
				{},
				{},
			);

			expect(result).toEqual([page]);
			expect(requestWithAuthentication).toHaveBeenCalledTimes(1);
			expect(requestWithAuthentication.mock.calls[0][1].qs).toEqual({ limit: 100, offset: 0 });
		});

		it('should paginate across multiple raw response pages when dataKey is undefined', async () => {
			const pages = [
				{
					contacts: Array.from({ length: 100 }, (_, i) => ({ id: String(i) })),
					meta: { total: '250' },
				},
				{
					contacts: Array.from({ length: 100 }, (_, i) => ({ id: String(i + 100) })),
					meta: { total: '250' },
				},
				{
					contacts: Array.from({ length: 50 }, (_, i) => ({ id: String(i + 200) })),
					meta: { total: '250' },
				},
			];
			let calls = 0;
			requestWithAuthentication.mockImplementation(async () => {
				calls += 1;
				if (calls > 5) {
					throw new Error('Infinite pagination loop');
				}
				return pages[calls - 1];
			});

			const result = await activeCampaignApiRequestAllItems.call(
				executeFunctions,
				'GET',
				requestPath`/api/3/contacts`,
				{},
				{},
			);

			expect(result).toEqual(pages);
			expect(requestWithAuthentication).toHaveBeenCalledTimes(3);
			expect(requestWithAuthentication.mock.calls.map(([, opts]) => opts.qs.offset)).toEqual([
				0, 100, 200,
			]);
		});

		it('should advance offset using paginationKey when raw pages are smaller than limit', async () => {
			const pages = [
				{
					contacts: Array.from({ length: 20 }, (_, i) => ({ id: String(i) })),
					meta: { total: '35' },
				},
				{
					contacts: Array.from({ length: 15 }, (_, i) => ({ id: String(i + 20) })),
					meta: { total: '35' },
				},
			];
			let calls = 0;
			requestWithAuthentication.mockImplementation(async () => {
				calls += 1;
				if (calls > 5) {
					throw new Error('Infinite pagination loop');
				}
				return pages[calls - 1];
			});

			const result = await activeCampaignApiRequestAllItems.call(
				executeFunctions,
				'GET',
				requestPath`/api/3/contacts`,
				{},
				{},
				undefined,
				'contacts',
			);

			expect(result).toEqual(pages);
			expect(requestWithAuthentication).toHaveBeenCalledTimes(2);
			expect(requestWithAuthentication.mock.calls.map(([, opts]) => opts.qs.offset)).toEqual([
				0, 20,
			]);
		});

		it('should stop when a raw page has zero items even if meta.total is stale', async () => {
			const emptyPage = { contacts: [], meta: { total: '5' } };
			let calls = 0;
			requestWithAuthentication.mockImplementation(async () => {
				calls += 1;
				if (calls > 5) {
					throw new Error('Infinite pagination loop');
				}
				return emptyPage;
			});

			const result = await activeCampaignApiRequestAllItems.call(
				executeFunctions,
				'GET',
				requestPath`/api/3/contacts`,
				{},
				{},
				undefined,
				'contacts',
			);

			expect(result).toEqual([emptyPage]);
			expect(requestWithAuthentication).toHaveBeenCalledTimes(1);
		});

		it('should paginate simplified items and stop on an empty trailing page', async () => {
			const page1 = { contacts: [{ id: '1' }, { id: '2' }], meta: { total: '5' } };
			const page2 = { contacts: [], meta: { total: '5' } };
			let calls = 0;
			requestWithAuthentication.mockImplementation(async () => {
				calls += 1;
				if (calls > 5) {
					throw new Error('Infinite pagination loop');
				}
				return calls === 1 ? page1 : page2;
			});

			const result = await activeCampaignApiRequestAllItems.call(
				executeFunctions,
				'GET',
				requestPath`/api/3/contacts`,
				{},
				{},
				'contacts',
			);

			expect(result).toEqual([{ id: '1' }, { id: '2' }]);
			expect(requestWithAuthentication).toHaveBeenCalledTimes(2);
			expect(requestWithAuthentication.mock.calls.map(([, opts]) => opts.qs.offset)).toEqual([
				0, 2,
			]);
		});

		it('should paginate simplified items until a short page without meta.total', async () => {
			const page1 = {
				contacts: Array.from({ length: 100 }, (_, i) => ({ id: String(i) })),
			};
			const page2 = {
				contacts: Array.from({ length: 25 }, (_, i) => ({ id: String(i + 100) })),
			};
			let calls = 0;
			requestWithAuthentication.mockImplementation(async () => {
				calls += 1;
				if (calls > 5) {
					throw new Error('Infinite pagination loop');
				}
				return calls === 1 ? page1 : page2;
			});

			const result = await activeCampaignApiRequestAllItems.call(
				executeFunctions,
				'GET',
				requestPath`/api/3/contacts`,
				{},
				{},
				'contacts',
			);

			expect(result).toHaveLength(125);
			expect(requestWithAuthentication).toHaveBeenCalledTimes(2);
			expect(requestWithAuthentication.mock.calls.map(([, opts]) => opts.qs.offset)).toEqual([
				0, 100,
			]);
		});

		it('should paginate raw pages by effective limit until empty without meta.total', async () => {
			const page1 = {
				contacts: Array.from({ length: 20 }, (_, i) => ({ id: String(i) })),
				meta: { page_input: { limit: 20 } },
			};
			const page2 = {
				contacts: [],
				meta: { page_input: { limit: 20 } },
			};
			let calls = 0;
			requestWithAuthentication.mockImplementation(async () => {
				calls += 1;
				if (calls > 5) {
					throw new Error('Infinite pagination loop');
				}
				return calls === 1 ? page1 : page2;
			});

			const result = await activeCampaignApiRequestAllItems.call(
				executeFunctions,
				'GET',
				requestPath`/api/3/contacts`,
				{},
				{},
				undefined,
				'contacts',
			);

			expect(result).toEqual([page1]);
			expect(requestWithAuthentication).toHaveBeenCalledTimes(2);
			expect(requestWithAuthentication.mock.calls.map(([, opts]) => opts.qs.offset)).toEqual([
				0, 20,
			]);
		});
	});
});
