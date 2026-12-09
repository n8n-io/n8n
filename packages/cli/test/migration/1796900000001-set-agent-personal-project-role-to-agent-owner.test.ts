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

const MIGRATION_NAME = 'SetAgentPersonalProjectRoleToAgentOwner1796900000001';

describe('SetAgentPersonalProjectRoleToAgentOwner migration', () => {
	let dataSource: DataSource;
	const agentAccountId = randomUUID();
	const personId = randomUUID();
	const agentProjectId = randomUUID();
	const personProjectId = randomUUID();
	const teamProjectId = randomUUID();

	async function withContext<T>(fn: (context: TestMigrationContext) => Promise<T>): Promise<T> {
		const context = createTestMigrationContext(dataSource);
		try {
			return await fn(context);
		} finally {
			await context.queryRunner.release();
		}
	}

	const query = async <T>(sql: string, params?: Record<string, unknown>) =>
		await withContext(async (ctx) => {
			const resolved = sql.replace(/\{(\w+)\}/g, (_, table: string) => ctx.escape.tableName(table));
			return await ctx.runQuery<T>(resolved, params);
		});

	const roleOf = async (userId: string, projectId: string) => {
		const rows = await query<Array<{ role: string }>>(
			'SELECT "role" FROM {project_relation} WHERE "userId" = :userId AND "projectId" = :projectId',
			{ userId, projectId },
		);
		return rows[0]?.role;
	};

	const insertProject = async (id: string, type: string, creatorId: string | null) => {
		const now = new Date();
		await query(
			'INSERT INTO {project} ("id", "name", "type", "creatorId", "createdAt", "updatedAt") VALUES (:id, :id, :type, :creatorId, :now, :now)',
			{ id, type, creatorId, now },
		);
	};

	const insertRelation = async (userId: string, projectId: string, role: string) => {
		const now = new Date();
		await query(
			'INSERT INTO {project_relation} ("userId", "projectId", "role", "createdAt", "updatedAt") VALUES (:userId, :projectId, :role, :now, :now)',
			{ userId, projectId, role, now },
		);
	};

	beforeEach(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
		await withContext(async (ctx) => await ctx.queryRunner.clearDatabase());
		await initDbUpToMigration(MIGRATION_NAME);

		for (const [slug, roleType] of [
			['global:agent', 'global'],
			['global:member', 'global'],
			['project:personalOwner', 'project'],
			['project:editor', 'project'],
		]) {
			await query(
				'INSERT INTO {role} ("slug", "roleType", "systemRole") VALUES (:slug, :roleType, :systemRole) ON CONFLICT DO NOTHING',
				{ slug, roleType, systemRole: true },
			);
		}
		await query(
			'INSERT INTO {user} ("id", "kind", "roleSlug") VALUES (:id, \'service\', \'global:agent\')',
			{ id: agentAccountId },
		);
		await query(
			'INSERT INTO {user} ("id", "kind", "roleSlug", "email") VALUES (:id, \'person\', \'global:member\', \'person@n8n.io\')',
			{ id: personId },
		);
		await insertProject(agentProjectId, 'personal', agentAccountId);
		await insertProject(personProjectId, 'personal', personId);
		await insertProject(teamProjectId, 'team', null);
		await insertRelation(agentAccountId, agentProjectId, 'project:personalOwner');
		await insertRelation(personId, personProjectId, 'project:personalOwner');
		await insertRelation(agentAccountId, teamProjectId, 'project:editor');
	});

	it('gives the agent account the read-only role in its personal project only', async () => {
		await runSingleMigration(MIGRATION_NAME);

		expect(await roleOf(agentAccountId, agentProjectId)).toBe('project:agentOwner');
		expect(await roleOf(personId, personProjectId)).toBe('project:personalOwner');
		expect(await roleOf(agentAccountId, teamProjectId)).toBe('project:editor');
	});

	it('gives full ownership back on rollback and runs again', async () => {
		await runSingleMigration(MIGRATION_NAME);
		await undoLastSingleMigration();

		expect(await roleOf(agentAccountId, agentProjectId)).toBe('project:personalOwner');
		expect(await roleOf(personId, personProjectId)).toBe('project:personalOwner');

		await runSingleMigration(MIGRATION_NAME);

		expect(await roleOf(agentAccountId, agentProjectId)).toBe('project:agentOwner');
	});
});
