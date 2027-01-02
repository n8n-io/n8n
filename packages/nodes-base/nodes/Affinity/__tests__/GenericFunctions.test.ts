import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { requestPath } from 'n8n-workflow';

import { affinityApiRequest, affinityApiRequestAllItems } from '../GenericFunctions';

describe('Affinity GenericFunctions', () => {
	const request = vi.fn();
	const context = {
		getCredentials: vi.fn().mockResolvedValue({ apiKey: 'test-api-key' }),
		getNode: vi.fn(),
		helpers: { request },
	} as unknown as IExecuteFunctions;

	it('should encode path values as a single segment', async () => {
		request.mockResolvedValue({});
		const personId = '38706/organizations?x=1';

		await affinityApiRequest.call(context, 'GET', requestPath`/persons/${personId}`);

		expect(String(request.mock.calls[0][0].uri)).toBe(
			'https://api.affinity.co/persons/38706%2Forganizations%3Fx=1',
		);
	});

	it.each(['persons', 'organizations', 'list_entries'])(
		'should request every page of %s',
		async (propertyName) => {
			const pages: Record<string, IDataObject> = {
				first: { [propertyName]: [{ id: 1 }], next_page_token: 'second' },
				second: { [propertyName]: [{ id: 2 }], next_page_token: 'third' },
				third: { [propertyName]: [{ id: 3 }], next_page_token: null },
			};
			const requestedTokens: unknown[] = [];
			request.mockImplementation(async ({ qs }: { qs: IDataObject }) => {
				requestedTokens.push(qs.page_token);
				return pages[(qs.page_token as string) ?? 'first'];
			});

			// The node reuses the same query object for every input item
			const query: IDataObject = {};
			const getAll = async () =>
				await affinityApiRequestAllItems.call(
					context,
					propertyName,
					'GET',
					requestPath`/test`,
					{},
					query,
				);

			const allItems = [{ id: 1 }, { id: 2 }, { id: 3 }];
			expect(await getAll()).toEqual(allItems);
			expect(await getAll()).toEqual(allItems);
			expect(requestedTokens).toEqual([undefined, 'second', 'third', undefined, 'second', 'third']);
		},
	);
});
