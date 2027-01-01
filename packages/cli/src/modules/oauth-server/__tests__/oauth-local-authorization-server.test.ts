import type { JwtService, UrlService } from '@n8n/backend-services';
import type { ProtectedResourceRegistry } from '@n8n/backend-services/auth';
import { AuthorizationServerMetadataSchema } from '@n8n/inbound-auth';
import type { JWK } from 'jose';
import { mock } from 'vitest-mock-extended';

import type { AccessTokenRepository } from '../database/repositories/oauth-access-token.repository';
import type { OAuthClientUsageService } from '../oauth-client-usage.service';
import { OAuthServerLocalAuthorizationServer } from '../oauth-local-authorization-server';
import type { OAuthSigningJwksProvider } from '../oauth-signing-jwks.provider';

const BASE_URL = 'https://n8n.test';
const JWKS_URI = `${BASE_URL}/rest/.well-known/jwks.json`;

const signingJwk: JWK = {
	kty: 'EC',
	kid: 'row-sig',
	use: 'sig',
	alg: 'ES256',
	crv: 'P-256',
	x: 'x-coordinate',
	y: 'y-coordinate',
};

describe('OAuthServerLocalAuthorizationServer', () => {
	const urlService = mock<UrlService>();
	const registry = mock<ProtectedResourceRegistry>();
	const jwksProvider = mock<OAuthSigningJwksProvider>();
	const accessTokens = mock<AccessTokenRepository>();
	const jwtService = mock<JwtService>();
	const clientUsage = mock<OAuthClientUsageService>();
	const server = new OAuthServerLocalAuthorizationServer(
		urlService,
		registry,
		jwksProvider,
		accessTokens,
		jwtService,
		clientUsage,
	);

	beforeEach(() => {
		vi.resetAllMocks();
		urlService.getInstanceBaseUrl.mockReturnValue(BASE_URL);
		urlService.getInstanceJwksUri.mockReturnValue(JWKS_URI);
		registry.getAllAdvertisedScopes.mockResolvedValue([]);
	});

	describe('getMetadata', () => {
		test('names the instance as issuer and advertises its JWKS and endpoints', async () => {
			const metadata = await server.getMetadata();

			expect(metadata).toMatchObject({
				issuer: BASE_URL,
				jwks_uri: JWKS_URI,
				authorization_endpoint: `${BASE_URL}/mcp-oauth/authorize`,
				token_endpoint: `${BASE_URL}/mcp-oauth/token`,
				registration_endpoint: `${BASE_URL}/mcp-oauth/register`,
				revocation_endpoint: `${BASE_URL}/mcp-oauth/revoke`,
			});
			expect(AuthorizationServerMetadataSchema.parse(metadata)).toEqual(metadata);
		});

		describe('grant types', () => {
			const FLAG = 'N8N_ENV_FEAT_SERVICE_ACCOUNTS';
			const originalValue = process.env[FLAG];

			beforeEach(() => {
				delete process.env[FLAG];
			});

			afterEach(() => {
				if (originalValue === undefined) delete process.env[FLAG];
				else process.env[FLAG] = originalValue;
			});

			test('advertises the grants of the authorization-code flow when service accounts are off', async () => {
				const metadata = await server.getMetadata();

				expect(metadata.grant_types_supported).toEqual(['authorization_code', 'refresh_token']);
			});

			test('also advertises the client-credentials grant when service accounts are on', async () => {
				process.env[FLAG] = 'true';

				const metadata = await server.getMetadata();

				expect(metadata.grant_types_supported).toEqual([
					'authorization_code',
					'refresh_token',
					'client_credentials',
				]);
			});
		});

		test('omits scopes_supported when no resource advertises scopes', async () => {
			const metadata = await server.getMetadata();

			expect(metadata).not.toHaveProperty('scopes_supported');
		});

		test('advertises the scopes of every registered resource', async () => {
			registry.getAllAdvertisedScopes.mockResolvedValue(['tool:read', 'tool:write']);

			const metadata = await server.getMetadata();

			expect(metadata.scopes_supported).toEqual(['tool:read', 'tool:write']);
		});
	});

	describe('getJwks', () => {
		test('returns the published signing keys', async () => {
			jwksProvider.getPublicJwks.mockResolvedValue([signingJwk]);

			await expect(server.getJwks()).resolves.toEqual({ keys: [signingJwk] });
		});
	});

	describe('recordPublicApiUse', () => {
		const claims = { iss: BASE_URL, sub: 'user-1', client_id: 'client-1', jti: 'token-1' };

		test('records the use of a token that this server signed', () => {
			jwtService.decodeUnverified.mockReturnValue(claims);

			server.recordPublicApiUse('bearer');

			expect(clientUsage.recordUse).toHaveBeenCalledExactlyOnceWith({
				userId: 'user-1',
				clientId: 'client-1',
				isPublicApi: true,
				tokenId: 'token-1',
				accessToken: 'bearer',
			});
		});

		test('ignores a token of another issuer', () => {
			jwtService.decodeUnverified.mockReturnValue({ ...claims, iss: 'https://idp.example' });

			server.recordPublicApiUse('bearer');

			expect(clientUsage.recordUse).not.toHaveBeenCalled();
		});
	});

	describe('isAccessTokenActive', () => {
		test('answers from the access token rows', async () => {
			accessTokens.isActive.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

			await expect(server.isAccessTokenActive('live')).resolves.toBe(true);
			await expect(server.isAccessTokenActive('revoked')).resolves.toBe(false);
			expect(accessTokens.isActive).toHaveBeenNthCalledWith(1, 'live', {});
			expect(accessTokens.isActive).toHaveBeenNthCalledWith(2, 'revoked', {});
		});
	});
});
