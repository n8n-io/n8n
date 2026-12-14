import { testDb, testModules } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';

import { createUser } from '@test-integration/db/users';

import { AuthorizationCode } from '../database/entities/oauth-authorization-code.entity';
import { OAuthClient } from '../database/entities/oauth-client.entity';
import { AuthorizationCodeRepository } from '../database/repositories/oauth-authorization-code.repository';

let repository: AuthorizationCodeRepository;
let rows: Repository<AuthorizationCode>;
let user: User;
const clientId = 'auth-code-client';

const insertCode = async (
	overrides: Partial<Pick<AuthorizationCode, 'code' | 'clientId' | 'expiresAt' | 'used'>> = {},
) => {
	await repository.insertCode(
		{
			code: overrides.code ?? 'code-1',
			clientId: overrides.clientId ?? clientId,
			userId: user.id,
			redirectUri: 'https://example.com/callback',
			codeChallenge: 'challenge-abc',
			codeChallengeMethod: 'S256',
			state: null,
			resource: null,
			scope: [],
			expiresAt: overrides.expiresAt ?? Date.now() + 60_000,
			used: overrides.used ?? false,
		},
		{},
	);
};

beforeAll(async () => {
	await testModules.loadModules(['oauth-server']);
	await testDb.init();
	repository = Container.get(AuthorizationCodeRepository);
	rows = Container.get(DataSource).getRepository(AuthorizationCode);
	user = await createUser();
});

beforeEach(async () => {
	await Container.get(DataSource)
		.getRepository(OAuthClient)
		.save({
			id: clientId,
			name: 'Test client',
			redirectUris: ['https://example.com/callback'],
			grantTypes: ['authorization_code'],
			tokenEndpointAuthMethod: 'none',
		});
});

afterEach(async () => {
	await testDb.truncate(['AuthorizationCode', 'OAuthClient']);
});

afterAll(async () => {
	await testDb.terminate();
});

describe('AuthorizationCodeRepository', () => {
	test('findUnusedByCodeAndClient returns an unused code and excludes a used code', async () => {
		await insertCode({ code: 'unused-code', used: false });
		await insertCode({ code: 'used-code', used: true });

		expect(await repository.findUnusedByCodeAndClient('unused-code', clientId, {})).toMatchObject({
			code: 'unused-code',
			clientId,
			used: false,
		});
		expect(
			await repository.findUnusedByCodeAndClient('unused-code', 'other-client', {}),
		).toBeNull();
		expect(await repository.findUnusedByCodeAndClient('used-code', clientId, {})).toBeNull();
	});

	test('markAsUsed marks an unused code as used once and returns false when already used', async () => {
		await insertCode({ code: 'single-use', used: false });

		expect(await repository.markAsUsed('single-use', {})).toBe(true);
		expect((await rows.findOneByOrFail({ code: 'single-use' })).used).toBe(true);
		expect(await repository.markAsUsed('single-use', {})).toBe(false);
	});

	test('consumeCode consumes an unexpired unused code once and rejects used or expired codes', async () => {
		await insertCode({ code: 'valid-code', used: false, expiresAt: Date.now() + 60_000 });
		await insertCode({ code: 'expired-code', used: false, expiresAt: Date.now() - 1_000 });

		expect(await repository.consumeCode('valid-code', {})).toBe(true);
		expect((await rows.findOneByOrFail({ code: 'valid-code' })).used).toBe(true);
		expect(await repository.consumeCode('valid-code', {})).toBe(false);

		expect(await repository.consumeCode('expired-code', {})).toBe(false);
		expect((await rows.findOneByOrFail({ code: 'expired-code' })).used).toBe(false);
	});
});
