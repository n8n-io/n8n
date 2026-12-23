import type { MockProxy } from 'jest-mock-extended';
import { mock } from 'jest-mock-extended';
import type { IExecuteFunctions } from 'n8n-workflow';

import { FacebookGraphApi } from '../FacebookGraphApi.node';

describe('FacebookGraphApi node — credential domain restrictions', () => {
	let mockExecuteFunctions: MockProxy<IExecuteFunctions>;
	let node: FacebookGraphApi;
	let requestMock: jest.Mock;

	const setup = (credential: Record<string, unknown>, params: Record<string, unknown> = {}) => {
		const defaults: Record<string, unknown> = {
			hostUrl: 'graph.facebook.com',
			httpRequestMethod: 'GET',
			graphApiVersion: 'v23.0',
			node: '123456',
			edge: 'feed',
			options: {},
			sendBinaryData: false,
		};
		const all = { ...defaults, ...params };
		mockExecuteFunctions.getNodeParameter.mockImplementation((name: string) => all[name] as never);
		mockExecuteFunctions.getCredentials.mockResolvedValue({ accessToken: 'TOKEN', ...credential });
	};

	beforeEach(() => {
		jest.clearAllMocks();
		mockExecuteFunctions = mock<IExecuteFunctions>();
		node = new FacebookGraphApi();
		requestMock = jest.fn().mockResolvedValue({ id: '1' });

		mockExecuteFunctions.getInputData.mockReturnValue([{ json: {} }]);
		mockExecuteFunctions.getNode.mockReturnValue({
			id: 'test-node-id',
			name: 'Facebook Graph API',
			type: 'n8n-nodes-base.facebookGraphApi',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		});
		mockExecuteFunctions.continueOnFail.mockReturnValue(false);
		mockExecuteFunctions.helpers = {
			request: requestMock,
		} as never;
	});

	it('sends the request when the credential allows all domains', async () => {
		setup({ allowedHttpRequestDomains: 'all' });

		await node.execute.call(mockExecuteFunctions);

		expect(requestMock).toHaveBeenCalledTimes(1);
		expect(requestMock.mock.calls[0][0].allowedDomains).toBeUndefined();
	});

	it('sends the request when the host is in the allowed domains', async () => {
		setup({ allowedHttpRequestDomains: 'domains', allowedDomains: 'graph.facebook.com' });

		await node.execute.call(mockExecuteFunctions);

		expect(requestMock).toHaveBeenCalledTimes(1);
		expect(requestMock.mock.calls[0][0].allowedDomains).toBe('graph.facebook.com');
	});

	it.each([
		['no restriction field', {}],
		['All', { allowedHttpRequestDomains: 'all' }],
		[
			'Specific Domains',
			{ allowedHttpRequestDomains: 'domains', allowedDomains: 'other.example.com' },
		],
		['None', { allowedHttpRequestDomains: 'none' }],
	])('rejects a custom Host URL when the credential setting is %s', async (_, credential) => {
		for (const hostUrl of ['other.example.com', 'graph.facebook.com@other.example.com']) {
			setup(credential, { hostUrl });

			await expect(node.execute.call(mockExecuteFunctions)).rejects.toThrow('is not supported');
		}

		expect(requestMock).not.toHaveBeenCalled();
	});

	it.each(['graph.facebook.com', 'graph-video.facebook.com'])(
		'allows the built-in host %s when the credential blocks all domains',
		async (hostUrl) => {
			setup({ allowedHttpRequestDomains: 'none' }, { hostUrl });

			await node.execute.call(mockExecuteFunctions);

			expect(requestMock).toHaveBeenCalledTimes(1);
		},
	);

	it('limits the redirects of a built-in host to the built-in hosts when the credential blocks all domains', async () => {
		setup({ allowedHttpRequestDomains: 'none' });

		await node.execute.call(mockExecuteFunctions);

		expect(requestMock.mock.calls[0][0].allowedDomains).toBe(
			'graph.facebook.com, graph-video.facebook.com',
		);
	});

	it('does not limit the redirects of a built-in host when the credential allows all domains', async () => {
		setup({ allowedHttpRequestDomains: 'all' });

		await node.execute.call(mockExecuteFunctions);

		expect(requestMock.mock.calls[0][0].allowedDomains).toBeUndefined();
	});

	it('allows a built-in host that is missing from the allowed domains', async () => {
		setup(
			{ allowedHttpRequestDomains: 'domains', allowedDomains: 'other.example.com' },
			{ hostUrl: 'graph-video.facebook.com' },
		);

		await node.execute.call(mockExecuteFunctions);

		expect(requestMock).toHaveBeenCalledTimes(1);
		expect(requestMock.mock.calls[0][0].allowedDomains).toContain('graph-video.facebook.com');
	});
});
