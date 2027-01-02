import { mockDeep } from 'vitest-mock-extended';
import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { requestPath } from 'n8n-workflow';

import { boxApiRequest, boxApiRequestAllItemsMarker } from '../GenericFunctions';

describe('boxApiRequest', () => {
	it('should encode path values', async () => {
		const context = mockDeep<IExecuteFunctions>();
		context.helpers.requestOAuth2.mockResolvedValue({});

		const fileId = '5000948880/copy?x=1';
		await boxApiRequest.call(context, 'GET', requestPath`/files/${fileId}`);

		expect(context.helpers.requestOAuth2).toHaveBeenCalledWith(
			'boxOAuth2Api',
			expect.objectContaining({
				uri: expect.objectContaining({
					value: 'https://api.box.com/2.0/files/5000948880%2Fcopy%3Fx=1',
				}),
			}),
			expect.anything(),
		);
	});
});

describe('boxApiRequestAllItemsMarker', () => {
	it('sends the next_marker response value as the marker query parameter', async () => {
		const context = mockDeep<IExecuteFunctions>();
		const queries: IDataObject[] = [];

		context.helpers.requestOAuth2.mockImplementation(async (_credentials, options) => {
			const query = (options.qs ?? {}) as IDataObject;
			queries.push({ ...query });

			if (queries.length > 2) {
				throw new Error(
					'Page 1 was returned again because the marker query parameter was not sent',
				);
			}

			if (query.marker === 'page2marker') {
				return { entries: [{ id: 'webhook_2' }] };
			}

			return { entries: [{ id: 'webhook_1' }], next_marker: 'page2marker' };
		});

		const entries = await boxApiRequestAllItemsMarker.call(
			context,
			'entries',
			'GET',
			requestPath`/webhooks`,
		);

		expect(entries).toEqual([{ id: 'webhook_1' }, { id: 'webhook_2' }]);
		expect(queries).toEqual([{ limit: 100 }, { limit: 100, marker: 'page2marker' }]);
	});
});
