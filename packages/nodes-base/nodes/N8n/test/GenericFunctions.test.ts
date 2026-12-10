import { mockDeep } from 'vitest-mock-extended';
import type { ILoadOptionsFunctions } from 'n8n-workflow';
import { requestPath } from 'n8n-workflow';

import { apiRequest } from '../shared/GenericFunctions';

describe('apiRequest', () => {
	it('should encode path values and send the n8n node client header', async () => {
		const context = mockDeep<ILoadOptionsFunctions>();
		context.getCredentials.mockResolvedValue({
			apiKey: 'key123',
			baseUrl: 'https://test.app.n8n.cloud/api/v1',
		});
		context.helpers.httpRequestWithAuthentication.mockResolvedValue({});

		const workflowId = 'abc/def?x=1';
		await apiRequest.call(context, 'GET', requestPath`workflows/${workflowId}`, {});

		const [, options] = context.helpers.httpRequestWithAuthentication.mock.calls[0];
		expect(String(options.url)).toBe('https://test.app.n8n.cloud/api/v1/workflows/abc%2Fdef%3Fx=1');
		expect(options.headers).toEqual({ 'x-n8n-client': 'n8n-node' });
	});

	const requestOptionsFor = async (restriction: Record<string, string> = {}) => {
		const context = mockDeep<ILoadOptionsFunctions>();
		context.getCredentials.mockResolvedValue({
			apiKey: 'key123',
			baseUrl: 'https://test.app.n8n.cloud/api/v1',
			...restriction,
		});
		context.helpers.httpRequestWithAuthentication.mockResolvedValue({});

		await apiRequest.call(context, 'GET', requestPath`workflows`, {});

		const [, options] = context.helpers.httpRequestWithAuthentication.mock.calls[0];
		return options;
	};

	it('should not pass allowed domains to the request for a credential without a domain restriction', async () => {
		const options = await requestOptionsFor();

		expect(options.allowedDomains).toBeUndefined();
	});

	it('should add the host of the base URL to the allowed domains of the credential', async () => {
		const options = await requestOptionsFor({
			allowedHttpRequestDomains: 'domains',
			allowedDomains: 'example.com',
		});

		expect(options.allowedDomains).toBe('test.app.n8n.cloud, example.com');
	});

	it('should not pass allowed domains to the request for a credential that blocks the HTTP Request node', async () => {
		const options = await requestOptionsFor({ allowedHttpRequestDomains: 'none' });

		expect(options.allowedDomains).toBeUndefined();
	});
});
