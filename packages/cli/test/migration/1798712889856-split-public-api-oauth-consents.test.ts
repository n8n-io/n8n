import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	type TestMigrationContext,
	undoLastSingleMigration,
} from '@n8n/backend-test-utils';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

const MIGRATION_NAME = 'SplitPublicApiOAuthConsents1798712889856';

const USER_ID = 'b3e7a9c1-4f2d-4e8b-9a6c-1d2e3f4a5b6c';
const PUBLIC_API = 'https://n8n.example.com/api/v1';
const MCP = 'https://n8n.example.com/mcp-server/http';
const GRANTED_AT = 1_790_000_000_000;

type ConsentRow = {
	clientId: string;
	grantedAt: string | number;
	scope: string | string[];
	isPublicApi?: boolean | number;
};

describe('SplitPublicApiOAuthConsents migration', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await withContext(async ({ queryRunner }) => await queryRunner.clearDatabase());
		await initDbUpToMigration(MIGRATION_NAME);
		await insert('user', { id: USER_ID, email: 'user@example.com' });
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	async function withContext<T>(run: (context: TestMigrationContext) => Promise<T>): Promise<T> {
		const context = createTestMigrationContext(dataSource);
		try {
			return await run(context);
		} finally {
			await context.queryRunner.release();
		}
	}

	async function insert(table: string, row: Record<string, unknown>) {
		const names = Object.keys(row);
		await withContext(async ({ escape, runQuery }) => {
			await runQuery(
				`INSERT INTO ${escape.tableName(table)} (${names.map((name) => escape.columnName(name)).join(', ')})
				VALUES (${names.map((name) => `:${name}`).join(', ')})`,
				row,
			);
		});
	}

	async function insertClient(id: string, consentScope: string[]) {
		await insert('oauth_clients', {
			id,
			name: id,
			redirectUris: '[]',
			grantTypes: '[]',
		});
		await insert('oauth_user_consents', {
			userId: USER_ID,
			clientId: id,
			grantedAt: GRANTED_AT,
			scope: JSON.stringify(consentScope),
		});
	}

	async function insertRefreshToken(
		clientId: string,
		resource: string,
		scope: string[],
		createdAt = '2026-12-01 10:00:00.000',
	) {
		await insert('oauth_refresh_tokens', {
			token: randomUUID(),
			userId: USER_ID,
			clientId,
			resource,
			scope: JSON.stringify(scope),
			expiresAt: 4_102_444_800_000,
			familyId: randomUUID(),
			createdAt,
		});
	}

	async function readConsents() {
		const rows = await withContext(
			async ({ escape, runQuery }) =>
				await runQuery<ConsentRow[]>(`SELECT * FROM ${escape.tableName('oauth_user_consents')}`),
		);
		return rows
			.map(({ clientId, grantedAt, scope, isPublicApi }) => ({
				clientId,
				grantedAt: Number(grantedAt),
				scope: typeof scope === 'string' ? (JSON.parse(scope) as string[]) : scope,
				isPublicApi: isPublicApi === undefined ? undefined : Boolean(isPublicApi),
			}))
			.sort(
				(a, b) =>
					a.clientId.localeCompare(b.clientId) || Number(a.isPublicApi) - Number(b.isPublicApi),
			);
	}

	it('sorts each consent by the resource of its tokens', async () => {
		await insertClient('api', ['tag:list']);
		await insertRefreshToken('api', PUBLIC_API, ['tag:list']);
		await insertClient('mcp', ['workflow:read']);
		await insertRefreshToken('mcp', MCP, ['workflow:read']);
		await insertClient('no-tokens', ['workflow:read']);

		await runSingleMigration(MIGRATION_NAME);

		const grantedAt = GRANTED_AT;
		expect(await readConsents()).toEqual([
			{ clientId: 'api', grantedAt, scope: ['tag:list'], isPublicApi: true },
			{ clientId: 'mcp', grantedAt, scope: ['workflow:read'], isPublicApi: false },
			{ clientId: 'no-tokens', grantedAt, scope: ['workflow:read'], isPublicApi: false },
		]);
	});

	it('gives a client that used both a consent for each, with the scopes of its latest tokens', async () => {
		await insertClient('both', ['tag:list']);
		await insertRefreshToken('both', MCP, ['workflow:read'], '2026-12-01 10:00:00.000');
		await insertRefreshToken('both', PUBLIC_API, ['tag:read'], '2026-12-02 10:00:00.000');
		await insertRefreshToken('both', PUBLIC_API, ['tag:list'], '2026-12-03 10:00:00.000');

		await runSingleMigration(MIGRATION_NAME);

		const grantedAt = GRANTED_AT;
		expect(await readConsents()).toEqual([
			{ clientId: 'both', grantedAt, scope: ['workflow:read'], isPublicApi: false },
			{ clientId: 'both', grantedAt, scope: ['tag:list'], isPublicApi: true },
		]);
	});

	it('allows one consent of each kind for a user and client, and no second one', async () => {
		await insertClient('client', []);
		await runSingleMigration(MIGRATION_NAME);
		const consent = { userId: USER_ID, clientId: 'client', grantedAt: GRANTED_AT, scope: '[]' };

		await insert('oauth_user_consents', { ...consent, isPublicApi: true });

		await expect(
			insert('oauth_user_consents', { ...consent, isPublicApi: true }),
		).rejects.toThrow();
		expect(await readConsents()).toHaveLength(2);
	});

	it('keeps the foreign keys, so a deleted client takes its consents along', async () => {
		await insertClient('client', []);
		await runSingleMigration(MIGRATION_NAME);

		await withContext(async ({ escape, runQuery }) => {
			await runQuery(`DELETE FROM ${escape.tableName('oauth_clients')} WHERE id = 'client'`);
		});

		expect(await readConsents()).toEqual([]);
	});

	it('rolls back to one consent for each user and client, and runs again', async () => {
		await insertClient('api', ['tag:list']);
		await insertRefreshToken('api', PUBLIC_API, ['tag:list']);
		await insertClient('both', ['tag:list']);
		await insertRefreshToken('both', MCP, ['workflow:read']);
		await insertRefreshToken('both', PUBLIC_API, ['tag:list']);
		await runSingleMigration(MIGRATION_NAME);
		const migrated = await readConsents();

		await undoLastSingleMigration();

		expect(await readConsents()).toEqual([
			{ clientId: 'api', grantedAt: GRANTED_AT, scope: ['tag:list'], isPublicApi: undefined },
			{ clientId: 'both', grantedAt: GRANTED_AT, scope: ['workflow:read'], isPublicApi: undefined },
		]);
		await expect(
			insert('oauth_user_consents', {
				userId: USER_ID,
				clientId: 'api',
				grantedAt: GRANTED_AT,
				scope: '[]',
			}),
		).rejects.toThrow();

		await runSingleMigration(MIGRATION_NAME);

		expect(await readConsents()).toEqual(migrated);
	});
});
