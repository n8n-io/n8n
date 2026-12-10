import { mockDeep } from 'vitest-mock-extended';
import type { IExecuteFunctions } from 'n8n-workflow';
import { requestPath } from 'n8n-workflow';

import { freshdeskApiRequest } from '../GenericFunctions';

describe('freshdeskApiRequest', () => {
	it('should send the request through the freshdeskApi credential to an encoded URL', async () => {
		const context = mockDeep<IExecuteFunctions>();
		context.getCredentials.mockResolvedValue({ apiKey: 'fake-api-key', domain: 'acme' });
		context.helpers.requestWithAuthentication.mockResolvedValue({});

		const ticketId = '77/delete?x=1';
		await freshdeskApiRequest.call(context, 'GET', requestPath`/tickets/${ticketId}`);

		expect(context.helpers.requestWithAuthentication).toHaveBeenCalledWith(
			'freshdeskApi',
			expect.objectContaining({
				// The credential adds the Basic auth header, so the node must not set one
				headers: { 'Content-Type': 'application/json' },
				uri: expect.objectContaining({
					value: 'https://acme.freshdesk.com/api/v2/tickets/77%2Fdelete%3Fx=1',
				}),
			}),
		);
	});
});
