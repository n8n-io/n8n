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
import { randomUUID } from 'node:crypto';

const migration = 'AddSkillVersionTransferMetadata1796321228940';

describe('Skill version transfer metadata migration', () => {
	let dataSource: DataSource;
	let versionId: string;
	let originalRows: Record<string, unknown[]>;
	const tables = [
		'skill_version',
		'skill_file',
		'agent_skill_dependency',
		'agent_version_skill_dependency',
	];

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await withContext(async ({ queryRunner }) => await queryRunner.clearDatabase());
		await initDbUpToMigration(migration);
		versionId = randomUUID();
		await withContext(async (ctx) => {
			const identityId = randomUUID();
			await insert(ctx, 'user', { id: identityId, kind: 'service', roleSlug: 'global:agent' });
			await insert(ctx, 'project', { id: 'project-1', name: 'Project', type: 'team' });
			await insert(ctx, 'agents', {
				id: 'agent-1',
				name: 'Agent',
				projectId: 'project-1',
				identityId,
			});
			await insert(ctx, 'agent_history', {
				versionId: 'agent-version-1',
				agentId: 'agent-1',
				author: 'Test User',
			});
			await insert(ctx, 'skill', { id: 'skill-1', source: 'ui' });
			await insert(ctx, 'skill_version', {
				id: versionId,
				skillId: 'skill-1',
				version: 1,
				name: 'Example',
				description: 'Example skill',
				instructions: 'Read the guide.',
				frontmatter: JSON.stringify({ license: 'MIT' }),
				contentHash: 'a'.repeat(64),
				sourceRevision: 'source-commit',
			});
			await insert(ctx, 'skill_file', {
				skillVersionId: versionId,
				path: 'guide.md',
				content: '# Guide',
			});
			await insert(ctx, 'agent_skill_dependency', {
				agentId: 'agent-1',
				skillId: 'skill-1',
				skillVersionId: versionId,
			});
			await insert(ctx, 'agent_version_skill_dependency', {
				agentVersionId: 'agent-version-1',
				skillId: 'skill-1',
				skillVersionId: versionId,
			});
			originalRows = {};
			for (const table of tables) originalRows[table] = await rows(ctx, table);
		});
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	async function withContext<T>(run: (ctx: TestMigrationContext) => Promise<T>): Promise<T> {
		const ctx = createTestMigrationContext(dataSource);
		try {
			return await run(ctx);
		} finally {
			await ctx.queryRunner.release();
		}
	}

	async function insert(ctx: TestMigrationContext, table: string, row: Record<string, unknown>) {
		const keys = Object.keys(row);
		await ctx.runQuery(
			`INSERT INTO ${ctx.escape.tableName(table)} (${keys.map(ctx.escape.columnName).join(', ')}) VALUES (${keys.map((key) => `:${key}`).join(', ')})`,
			row,
		);
	}

	async function rows(ctx: TestMigrationContext, table: string) {
		return await ctx.runQuery<Array<Record<string, unknown>>>(
			`SELECT * FROM ${ctx.escape.tableName(table)}`,
		);
	}

	async function expectPreserved(ctx: TestMigrationContext, hasMetadata: boolean) {
		for (const table of tables) {
			const actual = await rows(ctx, table);
			if (table === 'skill_version' && hasMetadata) {
				expect(actual.map(({ originVersionId, versionNote, ...content }) => content)).toEqual(
					originalRows[table],
				);
			} else {
				expect(actual).toEqual(originalRows[table]);
			}
		}
		if (ctx.isSqlite) expect(await ctx.runQuery('PRAGMA foreign_key_check')).toEqual([]);
	}

	it('adds nullable metadata and keeps content, files and draft and published pins', async () => {
		await runSingleMigration(migration);
		await withContext(async (ctx) => {
			expect(await rows(ctx, 'skill_version')).toEqual([
				expect.objectContaining({ originVersionId: null, versionNote: null }),
			]);
			const table = await ctx.queryRunner.getTable(`${ctx.tablePrefix}skill_version`);
			for (const name of ['originVersionId', 'versionNote'])
				expect(table?.findColumnByName(name)?.isNullable).toBe(true);
			expect(table?.findColumnByName('versionNote')?.type).toBe(ctx.isPostgres ? 'json' : 'text');
			const originVersionId = randomUUID();
			for (const versionNote of [
				{ user: 'Updated the lookup rules.' },
				{ user: '{"type":"imported"}' },
				{ system: { type: 'imported' } },
				{ user: 'Imported the reviewed guide.', system: { type: 'imported' } },
				{ system: { type: 'import-kept-current', previousVersion: 1 } },
				{
					user: 'Keep the reviewed content.',
					system: { type: 'import-kept-current', previousVersion: 1 },
				},
			]) {
				await ctx.runQuery(
					`UPDATE ${ctx.escape.tableName('skill_version')} SET ${ctx.escape.columnName('originVersionId')} = :originVersionId, ${ctx.escape.columnName('versionNote')} = :versionNote`,
					{ originVersionId, versionNote: JSON.stringify(versionNote) },
				);
				const [stored] = await rows(ctx, 'skill_version');
				expect(stored.originVersionId).toBe(originVersionId);
				expect(
					typeof stored.versionNote === 'string'
						? JSON.parse(stored.versionNote)
						: stored.versionNote,
				).toEqual(versionNote);
			}
			await expectPreserved(ctx, true);
		});
		await undoLastSingleMigration();
		await withContext(async (ctx) => {
			const table = await ctx.queryRunner.getTable(`${ctx.tablePrefix}skill_version`);
			for (const name of ['originVersionId', 'versionNote'])
				expect(table?.findColumnByName(name)).toBeUndefined();
			await expectPreserved(ctx, false);
		});
		await runSingleMigration(migration);
		await withContext(async (ctx) => {
			expect(await rows(ctx, 'skill_version')).toEqual([
				expect.objectContaining({ originVersionId: null, versionNote: null }),
			]);
			await expectPreserved(ctx, true);
		});
	});

	it('enforces one snapshot identity per Skill and allows versions without an origin', async () => {
		await runSingleMigration(migration);
		await withContext(async (ctx) => {
			const importedVersion = {
				id: randomUUID(),
				skillId: 'skill-1',
				version: 2,
				name: 'Imported',
				description: 'Imported skill',
				instructions: 'Read the guide.',
				contentHash: 'b'.repeat(64),
				originVersionId: randomUUID(),
			};
			await insert(ctx, 'skill_version', importedVersion);
			await expect(
				insert(ctx, 'skill_version', {
					...importedVersion,
					id: randomUUID(),
					version: 3,
					originVersionId: versionId,
				}),
			).rejects.toThrow(/unique/i);
			await expect(
				insert(ctx, 'skill_version', {
					...importedVersion,
					id: importedVersion.originVersionId,
					version: 3,
					originVersionId: null,
				}),
			).rejects.toThrow(/unique/i);
			await expect(
				insert(ctx, 'skill_version', { ...importedVersion, id: randomUUID(), version: 3 }),
			).rejects.toThrow(/unique/i);

			await insert(ctx, 'skill', { id: 'skill-2', source: 'ui' });
			await insert(ctx, 'skill_version', {
				...importedVersion,
				id: randomUUID(),
				skillId: 'skill-2',
				originVersionId: versionId,
			});
			await insert(ctx, 'skill_version', {
				...importedVersion,
				id: randomUUID(),
				skillId: 'skill-2',
				version: 1,
			});
			for (const version of [3, 4]) {
				await insert(ctx, 'skill_version', {
					...importedVersion,
					id: randomUUID(),
					version,
					originVersionId: null,
				});
			}
			await insert(ctx, 'skill_version', {
				...importedVersion,
				id: randomUUID(),
				version: 5,
				originVersionId: randomUUID(),
			});
			expect(await rows(ctx, 'skill_version')).toHaveLength(7);
		});
	});
});
