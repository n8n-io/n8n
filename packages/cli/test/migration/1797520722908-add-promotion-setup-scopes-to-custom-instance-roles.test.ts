import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	type TestMigrationContext,
} from '@n8n/backend-test-utils';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

const MIGRATION_NAME = 'AddPromotionSetupScopesToCustomInstanceRoles1797520722908';

const SOURCE_CONTROL_MANAGE = 'sourceControl:manage';
const PROMOTION_SETUP_SCOPES = [
	'promotions:manageEnvironments',
	'promotions:manageProviders',
	'promotions:readEnvironments',
	'promotions:readProviders',
];

interface RoleData {
	slug: string;
	roleType: string;
	systemRole: boolean;
	scopes: string[];
}

describe('AddPromotionSetupScopesToCustomInstanceRoles Migration', () => {
	let dataSource: DataSource;

	beforeEach(async () => {
		const dbConnection = Container.get(DbConnection);
		await dbConnection.init();

		dataSource = Container.get(DataSource);
		const context = createTestMigrationContext(dataSource);
		await context.queryRunner.clearDatabase();
		await initDbUpToMigration(MIGRATION_NAME);
	});

	afterEach(async () => {
		const dbConnection = Container.get(DbConnection);
		await dbConnection.close();
	});

	async function insertScope(context: TestMigrationContext, slug: string): Promise<void> {
		const tableName = context.escape.tableName('scope');
		const slugColumn = context.escape.columnName('slug');
		const displayNameColumn = context.escape.columnName('displayName');
		const descriptionColumn = context.escape.columnName('description');

		await context.runQuery(
			`INSERT INTO ${tableName} (${slugColumn}, ${displayNameColumn}, ${descriptionColumn}) VALUES (:slug, :displayName, NULL) ON CONFLICT (${slugColumn}) DO NOTHING`,
			{ slug, displayName: slug },
		);
	}

	async function insertRole(context: TestMigrationContext, role: RoleData): Promise<void> {
		const roleTable = context.escape.tableName('role');
		const roleScopeTable = context.escape.tableName('role_scope');
		const slug = context.escape.columnName('slug');
		const displayName = context.escape.columnName('displayName');
		const roleType = context.escape.columnName('roleType');
		const systemRole = context.escape.columnName('systemRole');
		const createdAt = context.escape.columnName('createdAt');
		const updatedAt = context.escape.columnName('updatedAt');
		const roleSlug = context.escape.columnName('roleSlug');
		const scopeSlug = context.escape.columnName('scopeSlug');

		await context.runQuery(
			`INSERT INTO ${roleTable} (${slug}, ${displayName}, ${roleType}, ${systemRole}, ${createdAt}, ${updatedAt}) VALUES (:slug, :displayName, :roleType, :systemRole, :createdAt, :updatedAt)`,
			{
				slug: role.slug,
				displayName: role.slug,
				roleType: role.roleType,
				systemRole: role.systemRole,
				createdAt: new Date(),
				updatedAt: new Date(),
			},
		);

		for (const scope of role.scopes) {
			await insertScope(context, scope);
			await context.runQuery(
				`INSERT INTO ${roleScopeTable} (${roleSlug}, ${scopeSlug}) VALUES (:roleSlug, :scope)`,
				{ roleSlug: role.slug, scope },
			);
		}
	}

	async function scopesOfRole(context: TestMigrationContext, slug: string): Promise<string[]> {
		const tableName = context.escape.tableName('role_scope');
		const roleSlug = context.escape.columnName('roleSlug');
		const scopeSlug = context.escape.columnName('scopeSlug');

		const rows = await context.runQuery<Array<{ scopeSlug: string }>>(
			`SELECT ${scopeSlug} AS "scopeSlug" FROM ${tableName} WHERE ${roleSlug} = :slug`,
			{ slug },
		);
		return rows.map((row) => row.scopeSlug).sort();
	}

	it('grants the setup scopes only to custom instance roles that can manage source control', async () => {
		const roles: RoleData[] = [
			{
				slug: 'global:settings-admin',
				roleType: 'global',
				systemRole: false,
				scopes: [SOURCE_CONTROL_MANAGE, 'user:list'],
			},
			// Already has one of the scopes, for example from an earlier, partial run.
			{
				slug: 'global:partly-granted',
				roleType: 'global',
				systemRole: false,
				scopes: [SOURCE_CONTROL_MANAGE, 'promotions:readProviders'],
			},
			{ slug: 'global:support', roleType: 'global', systemRole: false, scopes: ['user:list'] },
			// System role scopes are reconciled from code on every startup.
			{
				slug: 'global:system',
				roleType: 'global',
				systemRole: true,
				scopes: [SOURCE_CONTROL_MANAGE],
			},
			{
				slug: 'project:custom',
				roleType: 'project',
				systemRole: false,
				scopes: [SOURCE_CONTROL_MANAGE],
			},
		];

		const context = createTestMigrationContext(dataSource);
		for (const role of roles) await insertRole(context, role);
		await context.queryRunner.release();

		await runSingleMigration(MIGRATION_NAME);
		dataSource = Container.get(DataSource);

		const postContext = createTestMigrationContext(dataSource);
		expect(await scopesOfRole(postContext, 'global:settings-admin')).toEqual([
			...PROMOTION_SETUP_SCOPES,
			SOURCE_CONTROL_MANAGE,
			'user:list',
		]);
		expect(await scopesOfRole(postContext, 'global:partly-granted')).toEqual([
			...PROMOTION_SETUP_SCOPES,
			SOURCE_CONTROL_MANAGE,
		]);
		expect(await scopesOfRole(postContext, 'global:support')).toEqual(['user:list']);
		expect(await scopesOfRole(postContext, 'global:system')).toEqual([SOURCE_CONTROL_MANAGE]);
		expect(await scopesOfRole(postContext, 'project:custom')).toEqual([SOURCE_CONTROL_MANAGE]);
		await postContext.queryRunner.release();
	});
});
