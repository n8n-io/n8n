import type { Logger } from '@n8n/backend-common';
import {
	DnsResolver,
	InMemoryDnsCache,
	OutboundHttp,
	SsrfProtectionService,
} from '@n8n/backend-network';
import { type LocalServer, startServer } from '@n8n/backend-network/testing';
import { OAuthDiscoveryClient } from '@n8n/backend-services';
import { mockLogger } from '@n8n/backend-test-utils';
import { SsrfProtectionConfig } from '@n8n/config';
import { generateKeyPairSync } from 'node:crypto';
import { mock } from 'vitest-mock-extended';
import * as client from 'openid-client';

describe('OIDC discovery (real HTTP round-trip through the factory)', () => {
	let idpServer: LocalServer;

	const buildCustomFetch = () => {
		const outboundHttp = new OutboundHttp(
			mock<SsrfProtectionService>(),
			mock<SsrfProtectionConfig>({ enabled: true }),
			mock<Logger>(),
		);
		return outboundHttp
			.transport({ useDefaultSsrfPolicy: 'unsafe' })
			.asCustomFetch() as unknown as client.CustomFetch;
	};

	const discoveryDocument = (origin: string) => ({
		issuer: origin,
		authorization_endpoint: `${origin}/auth`,
		token_endpoint: `${origin}/token`,
		userinfo_endpoint: `${origin}/userinfo`,
		jwks_uri: `${origin}/jwks`,
		response_types_supported: ['code'],
		subject_types_supported: ['public'],
		id_token_signing_alg_values_supported: ['RS256'],
	});

	const jwk = {
		...generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'jwk' }),
		kid: 'k1',
		alg: 'RS256',
	};

	beforeAll(async () => {
		idpServer = await startServer((req, res) => {
			// eslint-disable-next-line @typescript-eslint/naming-convention
			res.writeHead(200, { 'content-type': 'application/json' });
			const body = req.url === '/jwks' ? { keys: [jwk] } : discoveryDocument(idpServer.url);
			res.end(JSON.stringify(body));
		});
	});

	afterAll(async () => await idpServer.close());

	beforeEach(() => idpServer.clear());

	it('fetches and parses the discovery document over a real socket', async () => {
		const customFetch = buildCustomFetch();

		const configuration = await client.discovery(
			new URL(`${idpServer.url}/.well-known/openid-configuration`),
			'real-client',
			'real-secret',
			undefined,
			{
				execute: [client.allowInsecureRequests],
				[client.customFetch]: customFetch,
			},
		);

		// The request actually went out over the wire ...
		expect(idpServer.captured).toEqual(['/.well-known/openid-configuration']);
		// ... and openid-client parsed the served metadata into a Configuration.
		expect(configuration.serverMetadata().issuer).toBe(idpServer.url);
		expect(configuration.serverMetadata().token_endpoint).toBe(`${idpServer.url}/token`);
	});

	it('reuses the same customFetch on the configuration for subsequent real requests', async () => {
		const customFetch = buildCustomFetch();

		const configuration = await client.discovery(
			new URL(`${idpServer.url}/.well-known/openid-configuration`),
			'real-client',
			'real-secret',
			undefined,
			{
				execute: [client.allowInsecureRequests],
				[client.customFetch]: customFetch,
			},
		);
		// The service sets the same fetch on the returned configuration so that
		// token-exchange / userinfo route through the factory too.
		configuration[client.customFetch] = customFetch;
		idpServer.clear();

		// Drive that carried fetch directly against a real endpoint.
		const response = await configuration[client.customFetch](`${idpServer.url}/token`, {
			method: 'GET',
			headers: {},
			body: null,
			redirect: 'manual',
		});

		expect(response.status).toBe(200);
		expect(idpServer.captured).toEqual(['/token']);
	});

	// The trusted source of the OIDC login is discovered with the same network rules as the login.
	describe('trusted source discovery client', () => {
		/** `blocked` collects the targets that the SSRF guard refused. */
		const buildDiscoveryClient = () => {
			// The default config: the strict transport enforces the policy even when it is off.
			const config = new SsrfProtectionConfig();
			const ssrf = new SsrfProtectionService(
				config,
				new DnsResolver(new InMemoryDnsCache(config)),
				mockLogger(),
			);
			const blocked: string[] = [];
			ssrf.events.on('ssrf.blocked', ({ reason }) => blocked.push(reason));
			const discovery = new OAuthDiscoveryClient(new OutboundHttp(ssrf, config, mockLogger()));
			return { discovery, blocked };
		};

		it('reads the document and JWKS of an internal http provider with the SSO rules', async () => {
			const { discovery, blocked } = buildDiscoveryClient();
			const url = `${idpServer.url}/.well-known/openid-configuration`;

			const fetched = await discovery.fetchOpenIdConfiguration(idpServer.url, {
				url,
				network: 'sso-login',
			});
			const jwks = await discovery.fetchJwks(`${idpServer.url}/jwks`, { network: 'sso-login' });

			expect(fetched?.document).toEqual(discoveryDocument(idpServer.url));
			expect(jwks.keys).toEqual([jwk]);
			expect(idpServer.captured).toEqual(['/.well-known/openid-configuration', '/jwks']);
			expect(blocked).toEqual([]);
		});

		it('refuses the same provider with the strict rules and sends no request', async () => {
			const { discovery, blocked } = buildDiscoveryClient();

			await expect(discovery.fetchOpenIdConfiguration(idpServer.url)).rejects.toThrow(
				'must use https',
			);
			await expect(discovery.fetchJwks(`${idpServer.url}/jwks`)).rejects.toThrow('must use https');
			expect(blocked).toEqual([]);
			// An https URL passes the scheme check, and the SSRF guard refuses the internal host.
			await expect(discovery.fetchJwks(`https://${idpServer.hostWithPort}/jwks`)).rejects.toThrow(
				`Request to "https://${idpServer.hostWithPort}/jwks" failed`,
			);

			expect(blocked).toHaveLength(1);
			expect(idpServer.captured).toEqual([]);
		});
	});
});
