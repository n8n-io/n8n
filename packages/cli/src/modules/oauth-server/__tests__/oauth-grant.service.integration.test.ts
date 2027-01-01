import { InvalidGrantError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { Logger } from '@n8n/backend-common';
import { testDb, testModules } from '@n8n/backend-test-utils';
import { AuthIdentity, type Person, TransactionRunner, User, UserRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mock } from 'vitest-mock-extended';

import {
	type EventService,
	ProtectedResourceRegistry,
	type UrlService,
	UserDeactivationHooks,
} from '@n8n/backend-services';
import { processUsers } from '@/modules/ldap.ee/helpers.ee';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { createManyUsers, createUser } from '@test-integration/db/users';

import { AccessToken } from '../database/entities/oauth-access-token.entity';
import { AuthorizationCode } from '../database/entities/oauth-authorization-code.entity';
import { OAuthClient } from '../database/entities/oauth-client.entity';
import { RefreshToken } from '../database/entities/oauth-refresh-token.entity';
import { UserConsent } from '../database/entities/oauth-user-consent.entity';
import { AccessTokenRepository } from '../database/repositories/oauth-access-token.repository';
import { AuthorizationCodeRepository } from '../database/repositories/oauth-authorization-code.repository';
import { OAuthClientRepository } from '../database/repositories/oauth-client.repository';
import { OAuthGrantRepository } from '../database/repositories/oauth-grant.repository';
import { RefreshTokenRepository } from '../database/repositories/oauth-refresh-token.repository';
import { UserConsentRepository } from '../database/repositories/oauth-user-consent.repository';
import { OAuthAuthorizationCodeService } from '../oauth-authorization-code.service';
import { OAuthConsentService } from '../oauth-consent.service';
import { OAuthGrantService } from '../oauth-grant.service';
import { OAuthServerConfig } from '../oauth-server.config';
import { OAuthServerService } from '../oauth-server.service';
import type { OAuthSessionService } from '../oauth-session.service';
import type { OAuthSigningKeyService } from '../oauth-signing-key.service';
import { OAuthTokenService } from '../oauth-token.service';

// Share the transaction adapter loaded by the built BaseRepository.
const { entityManagerOf, TypeOrmTransactionRunner } = createRequire(__filename)(
	'@n8n/db/dist/services/typeorm-transaction',
) as typeof import('@n8n/db/dist/services/typeorm-transaction');

const resourceUrl = 'https://example.com/mcp';
const registry = new ProtectedResourceRegistry(mock<Logger>());
registry.register({
	id: 'instance-mcp',
	surface: 'instance-mcp',
	isDefault: true,
	isFirstParty: true,
	getResourceUrl: () => resourceUrl,
	getAudiences: () => [resourceUrl],
	scopes: [],
	authorize: async () => true,
});
const urls = mock<UrlService>();
urls.getInstanceBaseUrl.mockReturnValue('https://example.com');
let dataSource: DataSource;
let peer: DataSource | undefined;
let observer: DataSource | undefined;
let grants: OAuthGrantRepository;
let peerTxRunner: TransactionRunner;
let peerGrants: OAuthGrantRepository;
let gate: OAuthGrantService;
let tokens: OAuthTokenService;
let peerTokens: OAuthTokenService;
let consentService: OAuthConsentService;
let server: OAuthServerService;
const sessions = mock<OAuthSessionService>();
let person: Person;
let otherUser: User;
const clientId = 'shared-client';
const grantEntities = [AccessToken, RefreshToken, AuthorizationCode, UserConsent];

beforeAll(async () => {
	await testModules.loadModules(['oauth-server']);
	await testDb.init();
	dataSource = Container.get(DataSource);
	grants = Container.get(OAuthGrantRepository);
	await grants.deleteGrantsForDisabledUsers();
	if (dataSource.options.type === 'postgres') {
		peer = await new DataSource({
			...dataSource.options,
			synchronize: false,
			migrationsRun: false,
			dropSchema: false,
			logging: false,
		}).initialize();
		observer = await new DataSource(peer.options).initialize();
		peerTxRunner = new TypeOrmTransactionRunner(peer, mock<Logger>());
		peerGrants = new OAuthGrantRepository(peer, peerTxRunner);
		peerTokens = new OAuthTokenService(
			mock<Logger>(),
			mock(),
			Container.get(UserRepository),
			new AccessTokenRepository(peer, peerTxRunner),
			new RefreshTokenRepository(peer, peerTxRunner),
			registry,
			mock<WorkflowFinderService>(),
			urls,
			mock<OAuthSigningKeyService>(),
			new OAuthGrantService(peerTxRunner, peerGrants),
			Container.get(OAuthServerConfig),
		);
	}
	gate = Container.get(OAuthGrantService);
	tokens = new OAuthTokenService(
		mock<Logger>(),
		mock(),
		Container.get(UserRepository),
		Container.get(AccessTokenRepository),
		Container.get(RefreshTokenRepository),
		registry,
		mock<WorkflowFinderService>(),
		urls,
		mock<OAuthSigningKeyService>(),
		gate,
		Container.get(OAuthServerConfig),
	);
	consentService = new OAuthConsentService(
		mock<Logger>(),
		sessions,
		Container.get(OAuthClientRepository),
		Container.get(UserConsentRepository),
		Container.get(OAuthAuthorizationCodeService),
		registry,
		urls,
		gate,
		mock<EventService>(),
	);
	server = new OAuthServerService(
		mock(),
		mock(),
		sessions,
		Container.get(OAuthClientRepository),
		tokens,
		Container.get(OAuthAuthorizationCodeService),
		Container.get(UserConsentRepository),
		registry,
		mock(),
		urls,
		mock(),
		mock(),
		consentService,
		gate,
	);
});

beforeEach(async () => {
	const hooks = new UserDeactivationHooks();
	hooks.register('oauth-server', async (userId, ctx) => await grants.deleteUserGrants(userId, ctx));
	Container.set(UserDeactivationHooks, hooks);
	person = await createUser();
	await dataSource.manager.save(AuthIdentity.create(person, person.id));
	otherUser = await createUser();
	await dataSource.getRepository(OAuthClient).save({
		id: clientId,
		name: 'Test client',
		redirectUris: ['https://example.com/callback'],
		grantTypes: ['authorization_code', 'refresh_token'],
		tokenEndpointAuthMethod: 'none',
	});
	await seedGrant(person.id);
	await seedGrant(otherUser.id);
});

afterEach(async () => {
	vi.restoreAllMocks();
	await testDb.truncate(['OAuthClient', 'AuthIdentity']);
});
afterAll(async () => {
	await observer?.destroy();
	await peer?.destroy();
	await testDb.terminate();
});

async function seedGrant(userId: string) {
	await dataSource
		.getRepository(AccessToken)
		.insert({ token: `access-${userId}`, clientId, userId });
	await dataSource.getRepository(RefreshToken).insert({
		token: `refresh-${userId}`,
		clientId,
		userId,
		resource: resourceUrl,
		scope: [],
		expiresAt: Date.now() + 60_000,
		// The column holds a UUID. The user ID makes the family easy to find.
		familyId: userId,
	});
	await Container.get(AuthorizationCodeRepository).insertCode(
		{
			code: `code-${userId}`,
			clientId,
			userId,
			redirectUri: 'https://example.com/callback',
			codeChallenge: 'challenge',
			codeChallengeMethod: 'S256',
			state: null,
			resource: resourceUrl,
			scope: [],
			expiresAt: Date.now() + 60_000,
			used: false,
		},
		{},
	);
	await Container.get(UserConsentRepository).saveGrant(
		{ userId, clientId, isPublicApi: false },
		[],
		{},
	);
}

async function expectGrantCounts(userId: string, count: number) {
	for (const entity of grantEntities) {
		expect(await dataSource.manager.count(entity, { where: { userId } })).toBe(count);
	}
}

it('clears the user grants on deactivation and requires consent after reactivation', async () => {
	await processUsers([], [], [person.id], true);
	expect((await dataSource.manager.findOneByOrFail(User, { id: person.id })).disabled).toBe(true);
	expect(await dataSource.manager.findOneBy(AuthIdentity, { userId: person.id })).toBeNull();
	await expectGrantCounts(person.id, 0);
	await expectGrantCounts(otherUser.id, 1);
	expect(await dataSource.manager.count(OAuthClient, { where: { id: clientId } })).toBe(1);

	person.disabled = false;
	await dataSource.manager.save(person);
	await expect(
		tokens.validateAndRotateRefreshToken(`refresh-${person.id}`, clientId),
	).rejects.toBeInstanceOf(InvalidGrantError);
	await expect(
		Container.get(OAuthAuthorizationCodeService).findAuthorizationCode(
			`code-${person.id}`,
			clientId,
		),
	).resolves.toBeNull();
	await expect(
		consentService.tryReuseConsent(person, {
			clientId,
			resource: resourceUrl,
			redirectUri: 'https://example.com/callback',
			codeChallenge: 'challenge',
			state: null,
		}),
	).resolves.toBeNull();
	await expectGrantCounts(person.id, 0);
	await expect(
		server.exchangeAuthorizationCode(mock({ client_id: clientId }), `code-${person.id}`),
	).rejects.toBeInstanceOf(InvalidGrantError);

	sessions.verifySession.mockReturnValue({
		clientId,
		resource: resourceUrl,
		redirectUri: 'https://example.com/callback',
		codeChallenge: 'new-challenge',
		state: null,
	});
	const { redirectUrl } = await consentService.handleConsentDecision('new-session', person, true);
	const code = new URL(redirectUrl).searchParams.get('code')!;
	vi.spyOn(tokens, 'generateTokenPair').mockReturnValue({
		tokenId: randomUUID(),
		accessToken: 'new-access',
		refreshToken: 'new-refresh',
		audience: resourceUrl,
	});
	const result = await server.exchangeAuthorizationCode(mock({ client_id: clientId }), code);
	expect(result).toMatchObject({ access_token: 'new-access', refresh_token: 'new-refresh' });
	await expectGrantCounts(person.id, 1);
	await expect(
		server.exchangeAuthorizationCode(mock({ client_id: clientId }), code),
	).rejects.toBeInstanceOf(InvalidGrantError);
});

it('keeps the code available when token persistence fails', async () => {
	vi.spyOn(tokens, 'generateTokenPair').mockReturnValue({
		tokenId: randomUUID(),
		accessToken: 'incomplete-access',
		refreshToken: `refresh-${person.id}`,
		audience: resourceUrl,
	});
	await expect(
		server.exchangeAuthorizationCode(mock({ client_id: clientId }), `code-${person.id}`),
	).rejects.toThrow();
	expect(
		await dataSource.manager.findOneBy(AccessToken, { token: 'incomplete-access' }),
	).toBeNull();
	expect(
		await dataSource.manager.findOneByOrFail(AuthorizationCode, { code: `code-${person.id}` }),
	).toMatchObject({ used: false });
	await expectGrantCounts(person.id, 1);
});

it('keeps the refresh token unused when the rotation fails to store the new tokens', async () => {
	// The first pair holds a refresh token that the other user already has, so its
	// insert fails. The mocked signing key cannot mint a pair for the second try.
	vi.spyOn(tokens, 'generateTokenPair')
		.mockReturnValueOnce({
			tokenId: randomUUID(),
			accessToken: 'incomplete-access',
			refreshToken: `refresh-${otherUser.id}`,
			audience: resourceUrl,
		})
		.mockReturnValue({
			tokenId: randomUUID(),
			accessToken: 'rotated-access',
			refreshToken: 'rotated-refresh',
			audience: resourceUrl,
		});

	await expect(
		tokens.validateAndRotateRefreshToken(`refresh-${person.id}`, clientId),
	).rejects.toThrow();

	expect(
		await dataSource.manager.findOneByOrFail(RefreshToken, { token: `refresh-${person.id}` }),
	).toMatchObject({ consumedAt: null });
	expect(
		await dataSource.manager.findOneBy(AccessToken, { token: 'incomplete-access' }),
	).toBeNull();
	await expect(
		tokens.validateAndRotateRefreshToken(`refresh-${person.id}`, clientId),
	).resolves.toMatchObject({ access_token: 'rotated-access', refresh_token: 'rotated-refresh' });
});

it('checks code expiry again after it acquires the user lock', async () => {
	const afterExpiry = Date.now() + 120_000;
	const original = grants.lockUserForGrant.bind(grants);
	vi.spyOn(grants, 'lockUserForGrant').mockImplementationOnce(async (...args) => {
		const found = await original(...args);
		vi.spyOn(Date, 'now').mockReturnValue(afterExpiry);
		return found;
	});
	await expect(
		server.exchangeAuthorizationCode(mock({ client_id: clientId }), `code-${person.id}`),
	).rejects.toBeInstanceOf(InvalidGrantError);
	expect(
		await dataSource.manager.findOneByOrFail(AuthorizationCode, { code: `code-${person.id}` }),
	).toMatchObject({ used: false });
	await expectGrantCounts(person.id, 1);
});

it('keeps grants when an enabled user changes their profile', async () => {
	person.firstName = 'Updated';
	await dataSource.manager.save(person);
	await expectGrantCounts(person.id, 1);
});

it('rolls back LDAP deactivation when grant cleanup fails', async () => {
	const original = grants.deleteUserGrants.bind(grants);
	vi.spyOn(grants, 'deleteUserGrants').mockImplementationOnce(async (...args) => {
		await original(...args);
		throw new Error('Abort cleanup');
	});
	await expect(processUsers([], [], [person.id], true)).rejects.toThrow('Abort cleanup');
	expect((await dataSource.manager.findOneByOrFail(User, { id: person.id })).disabled).toBe(false);
	expect(await dataSource.manager.findOneBy(AuthIdentity, { userId: person.id })).not.toBeNull();
	await expectGrantCounts(person.id, 1);
	await expectGrantCounts(otherUser.id, 1);
});

it('deactivates LDAP users when the OAuth module is inactive', async () => {
	Container.set(UserDeactivationHooks, new UserDeactivationHooks());
	const cleanup = vi.spyOn(grants, 'deleteUserGrants');
	await processUsers([], [], [person.id], true);
	expect((await dataSource.manager.findOneByOrFail(User, { id: person.id })).disabled).toBe(true);
	expect(await dataSource.manager.findOneBy(AuthIdentity, { userId: person.id })).toBeNull();
	expect(cleanup).not.toHaveBeenCalled();
});

it('clears pre-existing disabled-user grants when the module initializes', async () => {
	await dataSource.manager.update(User, { id: person.id }, { disabled: true });
	await grants.deleteGrantsForDisabledUsers();
	await expectGrantCounts(person.id, 0);
	await expectGrantCounts(otherUser.id, 1);
});

it('clears disabled-user grants across batches while keeping active-user grants', async () => {
	const disabledUsers = await createManyUsers(101, { disabled: true });
	for (const disabledUser of disabledUsers) await seedGrant(disabledUser.id);
	const transactions = vi.spyOn(Container.get(TransactionRunner), 'run');

	await grants.deleteGrantsForDisabledUsers();

	expect(transactions.mock.calls.length).toBeGreaterThanOrEqual(2);
	for (const entity of grantEntities) {
		expect(
			await dataSource.manager.count(entity, {
				where: { userId: In(disabledUsers.map(({ id }) => id)) },
			}),
		).toBe(0);
	}
	await expectGrantCounts(person.id, 1);
	await expectGrantCounts(otherUser.id, 1);
});

// Separate transactions need separate database connections. SQLite uses one writer.
it.runIf(process.env.DB_TYPE === 'postgresdb')(
	'finishes an admitted rotation before deactivation removes its results',
	async () => {
		const admitted = createDeferredPromise();
		const release = createDeferredPromise();
		const original = grants.lockUserForGrant.bind(grants);
		vi.spyOn(grants, 'lockUserForGrant').mockImplementationOnce(async (...args) => {
			const found = await original(...args);
			admitted.resolve();
			await release.promise;
			return found;
		});
		vi.spyOn(tokens, 'generateTokenPair').mockReturnValue({
			tokenId: randomUUID(),
			accessToken: randomUUID(),
			refreshToken: randomUUID(),
			audience: resourceUrl,
		});
		const rotating = tokens.validateAndRotateRefreshToken(`refresh-${person.id}`, clientId);
		await admitted.promise;
		const updating = createDeferredPromise<number>();
		const disabling = peerTxRunner.run({}, async (ctx) => {
			const manager = entityManagerOf(ctx.trx!);
			const [{ pid }] = await manager.query<Array<{ pid: number }>>(
				'SELECT pg_backend_pid() AS pid',
			);
			updating.resolve(pid);
			await manager.save(User, { id: person.id, disabled: true });
			await peerGrants.deleteUserGrants(person.id, ctx);
		});
		try {
			await expectBlocked(await updating.promise);
		} finally {
			release.resolve();
		}

		await Promise.all([rotating, disabling]);
		await expectGrantCounts(person.id, 0);
	},
);

it.runIf(process.env.DB_TYPE === 'postgresdb')(
	'rejects issuance after a concurrent deactivation commits',
	async () => {
		const disabled = createDeferredPromise();
		const release = createDeferredPromise();
		const disabling = peerTxRunner.run({}, async (ctx) => {
			const manager = entityManagerOf(ctx.trx!);
			await manager.save(User, { id: person.id, disabled: true });
			await peerGrants.deleteUserGrants(person.id, ctx);
			disabled.resolve();
			await release.promise;
		});
		await disabled.promise;
		const [{ pid }] = await dataSource.query<Array<{ pid: number }>>(
			'SELECT pg_backend_pid() AS pid',
		);
		const work = vi.fn();
		const issuing = expect(gate.runForActiveUser(person.id, work)).rejects.toBeInstanceOf(
			InvalidGrantError,
		);
		try {
			await expectBlocked(pid);
		} finally {
			release.resolve();
		}
		await Promise.all([disabling, issuing]);
		expect(work).not.toHaveBeenCalled();
		await expectGrantCounts(person.id, 0);
	},
);

it.runIf(process.env.DB_TYPE === 'postgresdb')(
	'finishes deactivation and grant cleanup before a concurrent reactivation',
	async () => {
		const disabled = createDeferredPromise();
		const release = createDeferredPromise();
		const disabling = peerTxRunner.run({}, async (ctx) => {
			const manager = entityManagerOf(ctx.trx!);
			await manager.save(User, { id: person.id, disabled: true });
			await peerGrants.deleteUserGrants(person.id, ctx);
			disabled.resolve();
			await release.promise;
		});
		await disabled.promise;
		const [{ pid }] = await dataSource.query<Array<{ pid: number }>>(
			'SELECT pg_backend_pid() AS pid',
		);
		const reactivating = dataSource.manager.update(User, { id: person.id }, { disabled: false });
		try {
			await expectBlocked(pid);
		} finally {
			release.resolve();
			await Promise.all([disabling, reactivating]);
		}
		expect((await dataSource.manager.findOneByOrFail(User, { id: person.id })).disabled).toBe(
			false,
		);
		await expectGrantCounts(person.id, 0);
		await expectGrantCounts(otherUser.id, 1);
	},
);

it.runIf(process.env.DB_TYPE === 'postgresdb')(
	'removes the tokens of a rotation in flight when the family is revoked',
	async () => {
		// The token that the seeded refresh token replaced, rotated before the grace period.
		await dataSource.getRepository(RefreshToken).insert({
			token: `previous-${person.id}`,
			clientId,
			userId: person.id,
			resource: resourceUrl,
			scope: [],
			expiresAt: Date.now() + 60_000,
			familyId: person.id,
			consumedAt: Date.now() - 60_000,
		});
		const admitted = createDeferredPromise();
		const release = createDeferredPromise();
		const original = grants.lockUserForGrant.bind(grants);
		vi.spyOn(grants, 'lockUserForGrant').mockImplementationOnce(async (...args) => {
			const found = await original(...args);
			admitted.resolve();
			await release.promise;
			return found;
		});
		vi.spyOn(tokens, 'generateTokenPair').mockReturnValue({
			tokenId: randomUUID(),
			accessToken: randomUUID(),
			refreshToken: randomUUID(),
			audience: resourceUrl,
		});
		const rotating = tokens.validateAndRotateRefreshToken(`refresh-${person.id}`, clientId);
		await admitted.promise;
		// The main pool can hold one connection, so the second request uses its own.
		const revoking = expect(
			peerTokens.validateAndRotateRefreshToken(`previous-${person.id}`, clientId),
		).rejects.toBeInstanceOf(InvalidGrantError);
		try {
			await expectLockWait();
		} finally {
			release.resolve();
		}

		await Promise.all([rotating, revoking]);
		expect(await dataSource.manager.countBy(RefreshToken, { familyId: person.id })).toBe(0);
		expect(await dataSource.manager.countBy(AccessToken, { clientId, userId: person.id })).toBe(0);
		await expectGrantCounts(otherUser.id, 1);
	},
);

it.runIf(process.env.DB_TYPE === 'postgresdb')(
	'removes the tokens of a rotation in flight when the grant is revoked',
	async () => {
		const admitted = createDeferredPromise();
		const release = createDeferredPromise();
		const original = grants.lockUserForGrant.bind(grants);
		vi.spyOn(grants, 'lockUserForGrant').mockImplementationOnce(async (...args) => {
			const found = await original(...args);
			admitted.resolve();
			await release.promise;
			return found;
		});
		vi.spyOn(tokens, 'generateTokenPair').mockReturnValue({
			tokenId: randomUUID(),
			accessToken: randomUUID(),
			refreshToken: randomUUID(),
			audience: resourceUrl,
		});
		const rotating = tokens.validateAndRotateRefreshToken(`refresh-${person.id}`, clientId);
		await admitted.promise;
		// The main pool can hold one connection, so the second request uses its own.
		const revoking = peerTokens.revokeAllTokensForGrant(clientId, person.id);
		try {
			await expectLockWait();
		} finally {
			release.resolve();
		}

		await Promise.all([rotating, revoking]);
		expect(await dataSource.manager.countBy(RefreshToken, { clientId, userId: person.id })).toBe(0);
		expect(await dataSource.manager.countBy(AccessToken, { clientId, userId: person.id })).toBe(0);
		await expectGrantCounts(otherUser.id, 1);
	},
);

async function expectLockWait() {
	await vi.waitFor(
		async () => {
			const [result] = await observer!.query<Array<{ waiting: boolean }>>(
				`SELECT count(*) > 0 AS waiting FROM pg_stat_activity
				 WHERE datname = current_database() AND wait_event_type = 'Lock'`,
			);
			expect(result.waiting).toBe(true);
		},
		{ timeout: 5000 },
	);
}

async function expectBlocked(pid: number) {
	await vi.waitFor(
		async () => {
			const [result] = await observer!.query<Array<{ blocked: boolean }>>(
				'SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked',
				[pid],
			);
			expect(result.blocked).toBe(true);
		},
		{ timeout: 5000 },
	);
}
