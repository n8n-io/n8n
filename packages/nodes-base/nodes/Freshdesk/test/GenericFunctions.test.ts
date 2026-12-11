import { mockDeep } from 'vitest-mock-extended';
import type { IExecuteFunctions } from 'n8n-workflow';
import { NodeApiError, requestPath } from 'n8n-workflow';

import { freshdeskApiRequest } from '../GenericFunctions';

describe('freshdeskApiRequest', () => {
	it('should encode path values in the request URL', async () => {
		const context = mockDeep<IExecuteFunctions>();
		context.getCredentials.mockResolvedValue({ apiKey: 'fake-api-key', domain: 'acme' });
		context.helpers.request.mockResolvedValue({});

		const ticketId = '77/delete?x=1';
		await freshdeskApiRequest.call(context, 'GET', requestPath`/tickets/${ticketId}`);

		expect(context.helpers.request).toHaveBeenCalledWith(
			expect.objectContaining({
				uri: expect.objectContaining({
					value: 'https://acme.freshdesk.com/api/v2/tickets/77%2Fdelete%3Fx=1',
				}),
			}),
		);
	});
});

describe('freshdeskApiRequest credential routing', () => {
	const createContext = (authentication: string) => {
		const context = mockDeep<IExecuteFunctions>();
		context.getNodeParameter.calledWith('authentication', 0).mockReturnValue(authentication);
		return context;
	};

	// requestPath encodes interpolated values, so each path is a literal
	it.each([
		['/tickets', requestPath`/tickets`],
		['/contacts', requestPath`/contacts`],
	])('should send %s requests with the OAuth2 credential', async (resource, path) => {
		const context = createContext('oAuth2');
		context.getCredentials.mockResolvedValue({
			domain: 'acme',
			orgDomain: 'acme.myfreshworks.com',
		});
		context.helpers.requestWithAuthentication.mockResolvedValue({ id: 1 });

		const response = await freshdeskApiRequest.call(context, 'GET', path);

		expect(response).toEqual({ id: 1 });
		expect(context.getCredentials).toHaveBeenCalledWith('freshdeskOAuth2Api');
		expect(context.helpers.requestWithAuthentication).toHaveBeenCalledWith(
			'freshdeskOAuth2Api',
			expect.objectContaining({
				uri: expect.objectContaining({ value: `https://acme.freshdesk.com/api/v2${resource}` }),
				headers: { 'Content-Type': 'application/json' },
			}),
		);
		expect(context.helpers.request).not.toHaveBeenCalled();
	});

	it('should keep sending the API key header with the API key credential', async () => {
		const context = createContext('apiKey');
		context.getCredentials.mockResolvedValue({ apiKey: 'fake-api-key', domain: 'acme' });
		context.helpers.request.mockResolvedValue({});

		await freshdeskApiRequest.call(context, 'GET', requestPath`/tickets`);

		expect(context.getCredentials).toHaveBeenCalledWith('freshdeskApi');
		expect(context.helpers.request).toHaveBeenCalledWith(
			expect.objectContaining({
				headers: {
					'Content-Type': 'application/json',
					Authorization: Buffer.from('fake-api-key:X').toString('base64'),
				},
			}),
		);
		expect(context.helpers.requestWithAuthentication).not.toHaveBeenCalled();
	});

	it('should throw a NodeApiError when the OAuth2 request fails', async () => {
		const context = createContext('oAuth2');
		context.getCredentials.mockResolvedValue({ domain: 'acme' });
		context.helpers.requestWithAuthentication.mockRejectedValue({
			httpCode: '403',
			message: 'You are not authorized to perform this action.',
		});

		await expect(
			freshdeskApiRequest.call(context, 'DELETE', requestPath`/tickets/1`),
		).rejects.toThrow(NodeApiError);
	});
});
