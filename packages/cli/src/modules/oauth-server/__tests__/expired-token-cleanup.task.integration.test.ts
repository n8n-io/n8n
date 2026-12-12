import { InvalidGrantError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { UrlService } from '@n8n/backend-services';
import { testDb } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import type { ModuleInterface } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { createOwner } from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';

import { AccessToken } from '../database/entities/oauth-access-token.entity';
import { OAuthClient } from '../database/entities/oauth-client.entity';
import { RefreshToken } from '../database/entities/oauth-refresh-token.entity';
import { AccessTokenRepository } from '../database/repositories/oauth-access-token.repository';
import { RefreshTokenRepository } from '../database/repositories/oauth-refresh-token.repository';
import { OAuthServerModule } from '../oauth-server.module';
import { OAuthTokenService } from '../oauth-token.service';

/**
 * The cleanup of expired tokens, against a real database. The clock is the only fake: the tokens,
 * the repositories and the task are the real ones.
 */
setupTestServer({
	modules: ['oauth-jwe', 'oauth-server', 'mcp', 'inbound-auth-core'],
	endpointGroups: ['mcp'],
});

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const clientId = 'cleanup-test-client';

type TokenEntity = typeof AccessToken | typeof RefreshToken;

let owner: User;
let resource: string;
let dataSource: DataSource;
let tokens: OAuthTokenService;

/** Runs the system tasks that the module registers, one time, as the scheduler does. */
async function runCleanup() {
	const module: ModuleInterface = new OAuthServerModule();
	const taskClasses = (await module.systemTasks?.()) ?? [];
	for (const taskClass of taskClasses) {
		await Container.get(taskClass).run(new AbortController().signal);
	}
}

const advance = (milliseconds: number) => vi.setSystemTime(Date.now() + milliseconds);

async function insertAccessTokens(names: string[], expiresAt: number | null) {
	const rows = names.map((token) => ({ token, clientId, userId: owner.id, resource, expiresAt }));
	// In chunks: SQLite limits the size of one insert statement.
	for (let i = 0; i < rows.length; i += 200) {
		await dataSource.getRepository(AccessToken).insert(rows.slice(i, i + 200));
	}
}

async function insertRefreshTokens(names: string[], expiresAt: number) {
	const rows = names.map((token) => ({
		token,
		clientId,
		userId: owner.id,
		resource,
		expiresAt,
		scope: [],
		familyId: randomUUID(),
	}));
	for (let i = 0; i < rows.length; i += 200) {
		await dataSource.getRepository(RefreshToken).insert(rows.slice(i, i + 200));
	}
}

const storedTokens = async (entity: TokenEntity): Promise<string[]> =>
	(
		await dataSource
			.getRepository<{ token: string }>(entity)
			.find({ select: { token: true }, order: { token: 'ASC' } })
	).map((row) => row.token);

const names = (prefix: string, count: number) =>
	Array.from({ length: count }, (_, i) => `${prefix}-${i}`);

/** A sign-in of a person: an access token and a refresh token, minted and stored as the code exchange does. */
async function signIn() {
	const pair = tokens.generateTokenPair(owner.id, clientId, resource, ['tool:read']);
	await tokens.saveTokenPair(
		pair.accessToken,
		pair.refreshToken,
		clientId,
		owner.id,
		['tool:read'],
		pair.audience,
	);
	return pair;
}

beforeAll(async () => {
	owner = await createOwner();
	dataSource = Container.get(DataSource);
	tokens = Container.get(OAuthTokenService);
	resource = `${Container.get(UrlService).getInstanceBaseUrl()}/mcp-server/http`;
});

beforeEach(async () => {
	// A whole second: the `exp` claim of a token has no milliseconds.
	vi.useFakeTimers({ toFake: ['Date'], now: Math.floor(Date.now() / 1000) * 1000 });
	await dataSource.getRepository(OAuthClient).save({
		id: clientId,
		name: 'Cleanup tests',
		redirectUris: ['https://example.com/callback'],
		grantTypes: ['authorization_code', 'refresh_token'],
		tokenEndpointAuthMethod: 'none',
	});
});

afterEach(async () => {
	vi.useRealTimers();
	await testDb.truncate(['AccessToken', 'RefreshToken', 'OAuthClient']);
});

describe('stored tokens', () => {
	test.each([
		['access tokens', AccessToken, insertAccessTokens],
		['refresh tokens', RefreshToken, insertRefreshTokens],
	] as const)(
		'removes only the %s that expired more than one hour ago',
		async (_, entity, insert) => {
			await insert(['expired-past-the-grace'], Date.now() - HOUR - 1);
			await insert(['expired-inside-the-grace'], Date.now() - HOUR + 1);
			await insert(['not-expired'], Date.now() + 1);

			await runCleanup();

			expect(await storedTokens(entity)).toEqual(['expired-inside-the-grace', 'not-expired']);
		},
	);

	test('keeps an access token that has no expiry', async () => {
		await insertAccessTokens(['expired-past-the-grace'], Date.now() - 2 * HOUR);
		await insertAccessTokens(['written-by-a-previous-version'], null);

		await runCleanup();

		expect(await storedTokens(AccessToken)).toEqual(['written-by-a-previous-version']);
	});

	test.each([
		['access tokens', AccessToken, () => Container.get(AccessTokenRepository), insertAccessTokens],
		[
			'refresh tokens',
			RefreshToken,
			() => Container.get(RefreshTokenRepository),
			insertRefreshTokens,
		],
	] as const)(
		'removes at most the given number of %s in one batch',
		async (_, entity, repository, insert) => {
			await insert(names('expired', 3), Date.now() - 2 * HOUR);

			const removed = await repository().deleteExpiredBatch(Date.now() - HOUR, 2, {});

			expect(removed).toBe(2);
			expect(await storedTokens(entity)).toHaveLength(1);
		},
	);

	test('removes every expired token and no other token when runs overlap', async () => {
		await insertAccessTokens(names('expired', 2500), Date.now() - 2 * HOUR);
		await insertAccessTokens(names('valid', 50), Date.now() + HOUR);
		await insertRefreshTokens(names('expired', 1200), Date.now() - 2 * HOUR);
		await insertRefreshTokens(names('valid', 50), Date.now() + HOUR);

		await Promise.all(Array.from({ length: 4 }, async () => await runCleanup()));

		for (const entity of [AccessToken, RefreshToken]) {
			const remaining = await storedTokens(entity);
			expect(remaining.filter((token) => token.startsWith('expired-'))).toHaveLength(0);
			expect(remaining.filter((token) => token.startsWith('valid-'))).toHaveLength(50);
		}
	});
});

describe('the tokens of a person', () => {
	test('keeps a valid access token working', async () => {
		const { accessToken } = await signIn();
		advance(HOUR / 2);

		await runCleanup();

		await expect(tokens.verifyAccessToken(accessToken)).resolves.toMatchObject({ clientId });
	});

	test('removes an expired access token and keeps the session working', async () => {
		const first = await signIn();
		advance(2 * HOUR + 1000);
		const refreshed = await tokens.validateAndRotateRefreshToken(first.refreshToken, clientId);

		await runCleanup();

		await expect(tokens.verifyAccessToken(refreshed.access_token)).resolves.toMatchObject({
			clientId,
		});
		await expect(
			tokens.validateAndRotateRefreshToken(refreshed.refresh_token!, clientId),
		).resolves.toMatchObject({ access_token: expect.any(String) });
		// The rotation above added one more access token.
		expect(await storedTokens(AccessToken)).not.toContain(first.accessToken);
		expect(await storedTokens(AccessToken)).toHaveLength(2);
	});

	test('removes an expired refresh token, and a refresh with it is still an invalid grant', async () => {
		const { refreshToken } = await signIn();
		advance(30 * DAY + HOUR + 1000);

		await runCleanup();

		await expect(
			tokens.validateAndRotateRefreshToken(refreshToken, clientId),
		).rejects.toBeInstanceOf(InvalidGrantError);
		expect(await storedTokens(RefreshToken)).toEqual([]);
	});
});
