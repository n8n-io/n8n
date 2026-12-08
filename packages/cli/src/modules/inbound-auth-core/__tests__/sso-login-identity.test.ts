import type { TransactionRunner, User, UserRepository } from '@n8n/db';
import {
	migrateToLatest,
	trustedSourceConfigSchemaFor,
	type TrustedSource,
	type Verified,
} from '@n8n/inbound-auth';
import { mock } from 'vitest-mock-extended';

import type { TrustedSourceIdentityEntity } from '../database/entities/trusted-source-identity.entity';
import type { TrustedSourceIdentityRepository } from '../database/repositories/trusted-source-identity.repository';
import {
	SsoLoginIdentityProxy,
	type SsoLoginIdentityProvider,
} from '../identity/sso-login-identity.proxy';
import { TrustedSourceIdentityService } from '../identity/trusted-source-identity.service';

const config = migrateToLatest(
	trustedSourceConfigSchemaFor('admin').parse({
		version: 3,
		authentication: { type: 'oauth2' },
		surfaces: { 'sso-login': { audiences: ['n8n-e2e'] }, trigger: { audiences: ['n8n-e2e'] } },
		login: {
			enabled: true,
			oidc: {
				discoveryEndpoint: 'https://idp.example/realms/test/.well-known/openid-configuration',
				clientId: 'n8n-e2e',
				clientSecret: 'secret',
			},
		},
	}),
	{ managedBy: 'admin' },
);

const source = mock<TrustedSource>({
	id: 'src-1',
	issuer: 'https://idp.example/realms/test',
	config,
});

// A Keycloak access token: `azp`, no `client_id`.
const verified = mock<Verified>({
	source,
	claims: {
		sub: 'kc-alice',
		email: 'alice@example.com',
		email_verified: true,
		azp: 'n8n-e2e',
		scope: 'openid email',
	},
});

describe('TrustedSourceIdentityService with a source that holds the SSO login', () => {
	const identities = mock<TrustedSourceIdentityRepository>();
	const provider = mock<SsoLoginIdentityProvider>();
	const proxy = new SsoLoginIdentityProxy();
	proxy.registerProvider('oidc', provider);
	const txRunner = mock<TransactionRunner>();
	txRunner.run.mockImplementation(async (_ctx, fn) => await fn({}));
	const service = new TrustedSourceIdentityService(
		mock(),
		identities,
		mock<UserRepository>(),
		txRunner,
		mock(),
		mock(),
		mock(),
		proxy,
	);

	const user = mock<User>({ id: 'user-1', disabled: false, role: { slug: 'global:member' } });

	beforeEach(() => {
		vi.clearAllMocks();
		process.env.N8N_ENV_FEAT_SSO_TRUSTED_SOURCE = 'true';
		identities.findBySubject.mockResolvedValue(
			mock<TrustedSourceIdentityEntity>({
				sourceId: 'src-1',
				subject: 'kc-alice',
				status: 'active',
				provenance: 'jit',
				lastSeenAt: new Date(),
				user,
			}),
		);
	});

	afterEach(() => {
		delete process.env.N8N_ENV_FEAT_SSO_TRUSTED_SOURCE;
	});

	it('maps a new caller with the SSO rules and writes the binding', async () => {
		identities.findBinding.mockResolvedValue(null);
		provider.resolveUser.mockResolvedValue({ ok: true, value: { user, outcome: 'provisioned' } });

		const result = await service.identify(verified);

		expect(result.ok && result.value.subject.id).toBe('user-1');
		expect(provider.resolveUser).toHaveBeenCalledWith(
			expect.objectContaining({ subject: 'kc-alice', emailVerified: true }),
			config.login,
		);
		expect(identities.insertIfAbsent).toHaveBeenCalledWith(
			{
				sourceId: 'src-1',
				subject: 'kc-alice',
				userId: 'user-1',
				provenance: 'jit',
				status: 'active',
			},
			{},
		);
	});

	it('uses the existing binding without the SSO rules', async () => {
		identities.findBinding.mockResolvedValue({ userId: 'user-1', status: 'active' });

		const result = await service.identify(verified);

		expect(result.ok).toBe(true);
		expect(provider.resolveUser).not.toHaveBeenCalled();
		expect(identities.insertIfAbsent).not.toHaveBeenCalled();
	});

	it('refuses when the SSO rules refuse', async () => {
		identities.findBinding.mockResolvedValue(null);
		provider.resolveUser.mockResolvedValue({ ok: false, reason: 'provision-refused' });

		expect(await service.identify(verified)).toEqual({ ok: false, reason: 'provision-refused' });
		expect(identities.insertIfAbsent).not.toHaveBeenCalled();
	});
});
