import type { IExecuteFunctions } from 'n8n-workflow';
import { requestPath } from 'n8n-workflow';
import type { Mock } from 'vitest';

import { helpscoutApiRequestAllItems } from './GenericFunctions';

describe('HelpScout GenericFunctions', () => {
	let mockContext: IExecuteFunctions;
	let mockRequestOAuth2: Mock;

	beforeEach(() => {
		mockRequestOAuth2 = vi.fn();
		mockContext = {
			helpers: {
				requestOAuth2: mockRequestOAuth2,
			},
			getNode: vi.fn().mockReturnValue({ name: 'HelpScout', type: 'helpScout' }),
		} as unknown as IExecuteFunctions;
		vi.clearAllMocks();
	});

	describe('helpscoutApiRequestAllItems', () => {
		it('should pass query params on the first request', async () => {
			mockRequestOAuth2.mockResolvedValueOnce({
				_embedded: { items: [{ id: 1 }] },
			});

			await helpscoutApiRequestAllItems.call(
				mockContext,
				'_embedded.items',
				'GET',
				requestPath`/v2/conversations`,
				{},
				{ status: 'active', sortField: 'createdAt' },
			);

			const requestOptions = mockRequestOAuth2.mock.calls[0][1];
			expect(requestOptions.qs).toEqual({ status: 'active', sortField: 'createdAt' });
		});

		it('should not pass query params on paginated requests', async () => {
			const paginationUrl = 'https://api.helpscout.net/v2/conversations?page=2&status=active';

			mockRequestOAuth2
				.mockResolvedValueOnce({
					_embedded: { items: [{ id: 1 }] },
					_links: { next: { href: paginationUrl } },
				})
				.mockResolvedValueOnce({
					_embedded: { items: [{ id: 2 }] },
				});

			const result = await helpscoutApiRequestAllItems.call(
				mockContext,
				'_embedded.items',
				'GET',
				requestPath`/v2/conversations`,
				{},
				{ status: 'active' },
			);

			// First call: query params passed
			expect(mockRequestOAuth2.mock.calls[0][1].qs).toEqual({ status: 'active' });
			// Second call (paginated): query params empty, URI used instead
			expect(mockRequestOAuth2.mock.calls[1][1].qs).toEqual({});
			expect(mockRequestOAuth2.mock.calls[1][1].uri).toBe(paginationUrl);
			expect(result).toEqual([{ id: 1 }, { id: 2 }]);
		});

		it('should stop when limit is reached', async () => {
			mockRequestOAuth2
				.mockResolvedValueOnce({
					_embedded: { items: [{ id: 1 }, { id: 2 }] },
					_links: { next: { href: 'https://api.helpscout.net/v2/items?page=2' } },
				})
				.mockResolvedValueOnce({
					_embedded: { items: [{ id: 3 }] },
				});

			const result = await helpscoutApiRequestAllItems.call(
				mockContext,
				'_embedded.items',
				'GET',
				requestPath`/v2/items`,
				{},
				{ limit: 2 },
			);

			expect(result).toEqual([{ id: 1 }, { id: 2 }]);
			expect(mockRequestOAuth2).toHaveBeenCalledTimes(1);
		});

		it('should accumulate all pages when no limit is set', async () => {
			mockRequestOAuth2
				.mockResolvedValueOnce({
					_embedded: { items: [{ id: 1 }] },
					_links: { next: { href: 'https://api.helpscout.net/v2/items?page=2' } },
				})
				.mockResolvedValueOnce({
					_embedded: { items: [{ id: 2 }] },
					_links: { next: { href: 'https://api.helpscout.net/v2/items?page=3' } },
				})
				.mockResolvedValueOnce({
					_embedded: { items: [{ id: 3 }] },
				});

			const result = await helpscoutApiRequestAllItems.call(
				mockContext,
				'_embedded.items',
				'GET',
				requestPath`/v2/items`,
			);

			expect(result).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
			expect(mockRequestOAuth2).toHaveBeenCalledTimes(3);
		});
		it('should stop at maxItems without sending it as a query parameter', async () => {
			mockRequestOAuth2
				.mockResolvedValueOnce({
					_embedded: { conversations: [{ id: 1 }, { id: 2 }] },
					_links: { next: { href: 'https://api.helpscout.net/v3/conversations?cursor=abc' } },
				})
				.mockResolvedValueOnce({
					_embedded: { conversations: [{ id: 3 }, { id: 4 }] },
					_links: { next: { href: 'https://api.helpscout.net/v3/conversations?cursor=def' } },
				});

			const result = await helpscoutApiRequestAllItems.call(
				mockContext,
				'_embedded.conversations',
				'GET',
				requestPath`/v3/conversations`,
				{},
				{ status: 'closed' },
				3,
			);

			expect(mockRequestOAuth2.mock.calls[0][1].qs).toEqual({ status: 'closed' });
			expect(mockRequestOAuth2.mock.calls[1][1].uri).toBe(
				'https://api.helpscout.net/v3/conversations?cursor=abc',
			);
			expect(mockRequestOAuth2).toHaveBeenCalledTimes(2);
			expect(result).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]);
		});

		it('should follow v3 cursor links until next is absent', async () => {
			mockRequestOAuth2
				.mockResolvedValueOnce({
					_embedded: { customers: [{ id: 1 }] },
					_links: { next: { href: 'https://api.helpscout.net/v3/customers?cursor=abc' } },
				})
				.mockResolvedValueOnce({
					_embedded: { customers: [{ id: 2 }] },
					_links: { next: { href: 'https://api.helpscout.net/v3/customers?cursor=def' } },
				})
				.mockResolvedValueOnce({
					_embedded: { customers: [{ id: 3 }] },
					_links: { self: { href: 'https://api.helpscout.net/v3/customers?cursor=def' } },
				});

			const result = await helpscoutApiRequestAllItems.call(
				mockContext,
				'_embedded.customers',
				'GET',
				requestPath`/v3/customers`,
			);

			expect(mockRequestOAuth2.mock.calls.map(([, options]) => String(options.uri))).toEqual([
				'https://api.helpscout.net/v3/customers',
				'https://api.helpscout.net/v3/customers?cursor=abc',
				'https://api.helpscout.net/v3/customers?cursor=def',
			]);
			expect(result).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
		});
	});
});
