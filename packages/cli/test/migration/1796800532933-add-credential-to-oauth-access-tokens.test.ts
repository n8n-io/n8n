import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	undoLastSingleMigration,
	type TestMigrationContext,
} from '@n8n/backend-test-utils';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { v7 as uuidv7 } from 'uuid';

const MIGRATION_NAME = 'AddCredentialToOAuthAccessTokens1796800532933';

describe('AddCredentialToOAuthAccessTokens Migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;

	const personId = uuidv7();
	const serviceAccountId = uuidv7();
	const credentialId = uuidv7();
	const otherCredentialId = uuidv7();
	const clientId = 'service-account-client';

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		const setup = createTestMigrationContext(dataSource);
		await setup.queryRunner.clearDatabase();
		await setup.queryRunner.release();
		await initDbUpToMigration(MIGRATION_NAME);

		context = createTestMigrationContext(dataSource);
		await insertUser(personId, 'person');
		await insertUser(serviceAccountId, 'service');
		await context.runQuery(
			`INSERT INTO ${table('service_account_details')} (${column('userId')}, name) VALUES (:serviceAccountId, 'Deploy bot')`,
			{ serviceAccountId },
		);
		await context.runQuery(
			`INSERT INTO ${table('oauth_clients')} (id, name, ${column('redirectUris')}, ${column('grantTypes')}, ${column('serviceAccountId')})
			 VALUES (:clientId, 'Deploy bot', '[]', '["client_credentials"]', :serviceAccountId)`,
			{ clientId, serviceAccountId },
		);
		for (const id of [credentialId, otherCredentialId]) {
			await context.runQuery(
				`INSERT INTO ${table('oauth_client_credential')} (id, ${column('clientId')}, name, type, verifier)
				 VALUES (:id, :clientId, 'Secret', 'client_secret', 'hash')`,
				{ id, clientId },
			);
		}
		// A token of a person, as the previous version writes it.
		await insertToken('existing-token', personId);
	});

	afterEach(async () => {
		await context.queryRunner.release();
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	const table = (name: string) => context.escape.tableName(name);
	const column = (name: string) => context.escape.columnName(name);

	/** Release the connection: on SQLite the migration waits for its write lock. */
	async function migrate(run: () => Promise<void>) {
		await context.queryRunner.release();
		await run();
		context = createTestMigrationContext(dataSource);
	}

	async function insertUser(id: string, kind: string) {
		await context.runQuery(
			`INSERT INTO ${table('user')} (id, ${column('roleSlug')}, ${column('kind')}) VALUES (:id, :roleSlug, :kind)`,
			{ id, roleSlug: 'global:member', kind },
		);
	}

	/** Without `credential`, inserts only the columns that the previous version writes. */
	async function insertToken(token: string, userId: string, credential?: string) {
		const row: Record<string, string> = {
			token,
			clientId,
			userId,
			...(credential !== undefined && { credentialId: credential }),
		};
		const names = Object.keys(row);
		await context.runQuery(
			`INSERT INTO ${table('oauth_access_tokens')} (${names.map(column).join(', ')}) VALUES (${names.map((n) => `:${n}`).join(', ')})`,
			row,
		);
	}

	async function selectTokens(): Promise<Array<Record<string, unknown>>> {
		return await context.runQuery(`SELECT * FROM ${table('oauth_access_tokens')} ORDER BY token`);
	}

	/** Type and nullability of the credential column, as the engine reports them. */
	async function credentialColumn(): Promise<{ type: string; nullable: boolean } | undefined> {
		if (context.isSqlite) {
			const rows = await context.runQuery<Array<{ name: string; type: string; notnull: number }>>(
				`PRAGMA table_info(${table('oauth_access_tokens')})`,
			);
			const found = rows.find((r) => r.name === 'credentialId');
			return found && { type: found.type.toLowerCase(), nullable: found.notnull === 0 };
		}
		const rows = await context.runQuery<Array<{ data_type: string; is_nullable: string }>>(
			`SELECT data_type, is_nullable FROM information_schema.columns
			 WHERE table_name = :name AND column_name = 'credentialId'`,
			{ name: `${context.tablePrefix}oauth_access_tokens` },
		);
		return rows[0] && { type: rows[0].data_type, nullable: rows[0].is_nullable === 'YES' };
	}

	async function foreignKeys(): Promise<
		Array<{ column: string; table: string; onDelete: string }>
	> {
		if (context.isSqlite) {
			const rows = await context.runQuery<
				Array<{ from: string; table: string; on_delete: string }>
			>(`PRAGMA foreign_key_list(${table('oauth_access_tokens')})`);
			return rows.map((r) => ({ column: r.from, table: r.table, onDelete: r.on_delete }));
		}
		const rows = await context.runQuery<
			Array<{ column: string; table: string; on_delete: string }>
		>(
			`SELECT kcu.column_name AS column, ccu.table_name AS table, rc.delete_rule AS on_delete
			 FROM information_schema.referential_constraints rc
			 JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = rc.constraint_name
			 JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = rc.constraint_name
			 WHERE kcu.table_name = :name`,
			{ name: `${context.tablePrefix}oauth_access_tokens` },
		);
		return rows.map((r) => ({ column: r.column, table: r.table, onDelete: r.on_delete }));
	}

	/** The column lists of the indexes on the token table. */
	async function indexedColumns(): Promise<string[][]> {
		if (context.isSqlite) {
			const indexes = await context.runQuery<Array<{ name: string }>>(
				`PRAGMA index_list(${table('oauth_access_tokens')})`,
			);
			const columns: string[][] = [];
			for (const { name } of indexes) {
				const info = await context.runQuery<Array<{ name: string }>>(
					`PRAGMA index_info(${column(name)})`,
				);
				columns.push(info.map((r) => r.name));
			}
			return columns;
		}
		const rows = await context.runQuery<Array<{ columns: string[] }>>(
			`SELECT array_agg(a.attname::text ORDER BY k.ordinality) AS columns
			 FROM pg_index i
			 JOIN pg_class t ON t.oid = i.indrelid
			 JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ordinality) ON true
			 JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
			 WHERE t.relname = :name
			 GROUP BY i.indexrelid`,
			{ name: `${context.tablePrefix}oauth_access_tokens` },
		);
		return rows.map((r) => r.columns);
	}

	/** The statement that creates the index on the credential column, as the engine stores it. */
	async function credentialIndexDefinition(): Promise<string> {
		const rows = context.isSqlite
			? await context.runQuery<Array<{ definition: string }>>(
					"SELECT sql AS definition FROM sqlite_master WHERE type = 'index' AND tbl_name = :name",
					{ name: `${context.tablePrefix}oauth_access_tokens` },
				)
			: await context.runQuery<Array<{ definition: string }>>(
					'SELECT indexdef AS definition FROM pg_indexes WHERE tablename = :name',
					{ name: `${context.tablePrefix}oauth_access_tokens` },
				);
		return rows.map((r) => r.definition).find((d) => d?.includes('credentialId')) ?? '';
	}

	describe('up', () => {
		it('adds a nullable credential column with a cascading foreign key and an index', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			expect(await credentialColumn()).toEqual({
				// Matches the type of `oauth_client_credential.id` on each engine.
				type: context.isSqlite ? 'varchar' : 'uuid',
				nullable: true,
			});
			expect(await foreignKeys()).toContainEqual({
				column: 'credentialId',
				table: `${context.tablePrefix}oauth_client_credential`,
				onDelete: 'CASCADE',
			});
			expect(await indexedColumns()).toContainEqual(['credentialId']);
			// Partial: the tokens without a credential are not in the index.
			expect(await credentialIndexDefinition()).toMatch(/WHERE.*credentialId.*IS NOT NULL/i);
		});

		it('leaves existing tokens unchanged, without a credential', async () => {
			const before = await selectTokens();

			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			expect(await selectTokens()).toEqual([{ ...before[0], credentialId: null }]);
		});

		it('accepts a token written by the previous version', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			await insertToken('new-token-of-a-person', personId);

			expect((await selectTokens()).map((t) => t.token)).toContain('new-token-of-a-person');
		});

		it('refuses a credential that does not exist', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			await expect(insertToken('orphan', serviceAccountId, uuidv7())).rejects.toThrow();
		});

		it('deletes the tokens of a credential with the credential, and no other token', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));
			await insertToken('token-of-credential', serviceAccountId, credentialId);
			await insertToken('token-of-other-credential', serviceAccountId, otherCredentialId);

			await context.runQuery(
				`DELETE FROM ${table('oauth_client_credential')} WHERE id = :credentialId`,
				{ credentialId },
			);

			expect((await selectTokens()).map((t) => t.token)).toEqual([
				'existing-token',
				'token-of-other-credential',
			]);
		});
	});

	describe('down', () => {
		it('removes the credential column, keeps all tokens, and can run up again', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));
			await insertToken('token-of-credential', serviceAccountId, credentialId);

			await migrate(async () => await undoLastSingleMigration());

			expect(await credentialColumn()).toBeUndefined();
			expect((await foreignKeys()).map((fk) => fk.column)).not.toContain('credentialId');
			expect(await indexedColumns()).not.toContainEqual(['credentialId']);
			expect((await selectTokens()).map((t) => t.token)).toEqual([
				'existing-token',
				'token-of-credential',
			]);

			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			expect(await credentialColumn()).toBeDefined();
		});
	});
});
