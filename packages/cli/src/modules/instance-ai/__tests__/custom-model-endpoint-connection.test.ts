import type { CustomFetch, OutboundHttp } from '@n8n/backend-network';
import { mock } from 'vitest-mock-extended';

import { CustomModelEndpointConnection } from '../custom-model-endpoint-connection';

describe('CustomModelEndpointConnection', () => {
	const oauth2 = {
		url: 'https://gateway.example.com/v1',
		authentication: 'oauth2',
		tokenUrl: 'https://login.example.com/token',
		clientId: 'client',
		clientSecret: 'secret',
	};

	it('signs in once for the model configs of one credential', async () => {
		const tokenFetch = vi.fn<CustomFetch>(
			async () => new Response(JSON.stringify({ access_token: 'token-1', expires_in: 3600 })),
		);
		const outboundHttp = mock<OutboundHttp>();
		outboundHttp.transport.mockReturnValue(
			mock<ReturnType<OutboundHttp['transport']>>({ asCustomFetch: () => tokenFetch }),
		);
		const connection = new CustomModelEndpointConnection(outboundHttp);
		const baseFetch = vi.fn<typeof fetch>(async () => new Response('{}'));

		// A run builds one config for the main model and one for each side model
		for (const config of [connection.fromCredential(oauth2), connection.fromCredential(oauth2)]) {
			await config.wrapFetch?.(baseFetch)('https://gateway.example.com/v1/responses', {
				headers: { authorization: `Bearer ${config.apiKey}` },
			});
		}

		expect(tokenFetch).toHaveBeenCalledTimes(1);
		const sent = baseFetch.mock.calls.map(([, init]) =>
			new Headers(init?.headers).get('authorization'),
		);
		expect(sent).toEqual(['Bearer token-1', 'Bearer token-1']);
	});

	it('gives each credential its own placeholder key', () => {
		const connection = new CustomModelEndpointConnection(mock<OutboundHttp>());
		const config = (headerValue: string) =>
			connection.fromCredential({
				url: 'https://gateway.example.com/v1',
				authentication: 'none',
				gatewayHeaders: { headers: [{ name: 'x-team', value: headerValue }] },
			});

		// The model factory keeps the API route of an endpoint by URL and key
		expect(config('a').apiKey).toBe(config('a').apiKey);
		expect(config('a').apiKey).not.toBe(config('b').apiKey);
	});
});
