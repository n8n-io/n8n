import type { Logger } from '@n8n/backend-common';
import type { UrlService } from '@n8n/backend-services';
import { SSO_TRUSTED_SOURCE_ID, type LocalAuthorizationServer } from '@n8n/inbound-auth';
import { mock } from 'vitest-mock-extended';

import { getCurrentAuthenticationMethod, isSamlOrOidcLoginEnabled } from '@/sso.ee/sso-helpers';

import { SsoTrustedSourceProvider } from '../sso-trusted-source.provider';

vi.mock('@/sso.ee/sso-helpers', () => ({
	isSamlOrOidcLoginEnabled: vi.fn(),
	getCurrentAuthenticationMethod: vi.fn(),
}));

const BASE_URL = 'https://n8n.example';
const jwk = {
	kty: 'EC',
	crv: 'P-256',
	x: 'x',
	y: 'y',
	kid: 'k1',
	alg: 'ES256',
	use: 'sig',
} as const;

let localServer = mock<LocalAuthorizationServer>();
let urlService = mock<UrlService>();
let provider: SsoTrustedSourceProvider;

const ssoOn = (method: 'saml' | 'oidc') => {
	vi.mocked(isSamlOrOidcLoginEnabled).mockReturnValue(true);
	vi.mocked(getCurrentAuthenticationMethod).mockReturnValue(method);
};

beforeEach(() => {
	vi.clearAllMocks();
	localServer = mock<LocalAuthorizationServer>();
	localServer.getMetadata.mockResolvedValue({
		issuer: BASE_URL,
		jwks_uri: `${BASE_URL}/.well-known/jwks.json`,
	});
	localServer.getJwks.mockResolvedValue({ keys: [jwk] });
	urlService = mock<UrlService>();
	urlService.getInstanceBaseUrl.mockReturnValue(BASE_URL);
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	provider = new SsoTrustedSourceProvider(localServer, urlService, logger);
});

describe('SsoTrustedSourceProvider', () => {
	it('names the sso source id', () => {
		expect(provider.sourceId).toBe(SSO_TRUSTED_SOURCE_ID);
	});

	it('derives nothing while SSO login is off, without reading the local server', async () => {
		vi.mocked(isSamlOrOidcLoginEnabled).mockReturnValue(false);

		expect(await provider.derive()).toBeUndefined();
		expect(localServer.getMetadata).not.toHaveBeenCalled();
	});

	it('derives a healthy built-in source from the OIDC login', async () => {
		ssoOn('oidc');

		const source = await provider.derive();

		expect(source).toMatchObject({
			id: 'sso',
			name: 'SSO (OIDC)',
			type: 'oauth2',
			issuer: BASE_URL,
			managedBy: 'sso',
			status: 'healthy',
			lastError: null,
			firstAuthenticatedAt: null,
		});
		expect(source?.config.surfaces).toEqual({ trigger: {} });
		expect(source?.config.identity.subject).toBe('n8n-user-id');
		expect(source?.config.authentication).toMatchObject({
			type: 'oauth2',
			keys: { kind: 'local-keystore' },
			client: { kind: 'virtual' },
		});
		expect(source?.metadata?.documents.map((document) => document.kind)).toEqual([
			'oauth2-authorization-server',
			'jwks',
		]);
	});

	it('names the protocol of a SAML login', async () => {
		ssoOn('saml');

		expect((await provider.derive())?.name).toBe('SSO (SAML)');
	});

	it('reads the local server once within the cache window', async () => {
		ssoOn('oidc');

		await provider.derive();
		await provider.derive();

		expect(localServer.getJwks).toHaveBeenCalledTimes(1);
	});

	it('reads the local server again when the instance base URL changes', async () => {
		ssoOn('oidc');
		await provider.derive();

		urlService.getInstanceBaseUrl.mockReturnValue('https://other.example');
		localServer.getMetadata.mockResolvedValue({
			issuer: 'https://other.example',
			jwks_uri: 'https://other.example/.well-known/jwks.json',
		});
		const source = await provider.derive();

		expect(source?.issuer).toBe('https://other.example');
		expect(localServer.getJwks).toHaveBeenCalledTimes(2);
	});

	it('derives an unusable source while the local server cannot be read, and retries', async () => {
		ssoOn('oidc');
		localServer.getMetadata.mockRejectedValueOnce(new Error('no provider yet'));

		const failed = await provider.derive();
		expect(failed).toMatchObject({ status: 'error', lastError: 'no provider yet', metadata: null });

		const recovered = await provider.derive();
		expect(recovered?.status).toBe('healthy');
	});

	it('refuses local server metadata that names another issuer', async () => {
		ssoOn('oidc');
		localServer.getMetadata.mockResolvedValue({
			issuer: 'https://someone-else.example',
			jwks_uri: 'https://someone-else.example/jwks',
		});

		const source = await provider.derive();

		expect(source?.status).toBe('error');
		expect(source?.lastError).toContain('names issuer');
	});
});
