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

const MIGRATION_NAME = 'AddChangeLocaleScopeToCustomRoles1797244889104';

const CHANGE_LOCALE = 'user:changeLocale';

/** The scopes of the "Manage users" option before this migration. */
const MANAGE_USERS = [
	'user:changeRole',
	'user:create',
	'user:delete',
	'user:enforceMfa',
	'user:generateInviteLink',
	'user:list',
	'user:read',
	'user:resetPassword',
	'user:update',
];

interface RoleData {
	slug: string;
	displayName: string;
	roleType: string;
	systemRole?: boolean;
}

interface RoleScopeRow {
	roleSlug: string;
	scopeSlug: string;
}

describe('AddChangeLocaleScopeToCustomRoles Migration', () => {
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

		const existing = await context.runQuery<unknown[]>(
			`SELECT ${slugColumn} FROM ${tableName} WHERE ${slugColumn} = :slug`,
			{ slug },
		);
		if (existing.length > 0) return;

		await context.runQuery(
			`INSERT INTO ${tableName} (${slugColumn}, ${displayNameColumn}, ${descriptionColumn}) VALUES (:slug, :displayName, :description)`,
			{ slug, displayName: slug, description: null },
		);
	}

	async function insertRole(context: TestMigrationContext, roleData: RoleData): Promise<void> {
		const tableName = context.escape.tableName('role');
		const slugColumn = context.escape.columnName('slug');
		const displayNameColumn = context.escape.columnName('displayName');
		const roleTypeColumn = context.escape.columnName('roleType');
		const systemRoleColumn = context.escape.columnName('systemRole');
		const createdAtColumn = context.escape.columnName('createdAt');
		const updatedAtColumn = context.escape.columnName('updatedAt');

		const insertSql = context.isPostgres
			? `INSERT INTO ${tableName} (${slugColumn}, ${displayNameColumn}, ${roleTypeColumn}, ${systemRoleColumn}, ${createdAtColumn}, ${updatedAtColumn}) VALUES (:slug, :displayName, :roleType, :systemRole, :createdAt, :updatedAt) ON CONFLICT (${slugColumn}) DO NOTHING`
			: `INSERT OR IGNORE INTO ${tableName} (${slugColumn}, ${displayNameColumn}, ${roleTypeColumn}, ${systemRoleColumn}, ${createdAtColumn}, ${updatedAtColumn}) VALUES (:slug, :displayName, :roleType, :systemRole, :createdAt, :updatedAt)`;

		await context.runQuery(insertSql, {
			slug: roleData.slug,
			displayName: roleData.displayName,
			roleType: roleData.roleType,
			systemRole: roleData.systemRole ?? false,
			createdAt: new Date(),
			updatedAt: new Date(),
		});
	}

	async function grantScopes(
		context: TestMigrationContext,
		roleSlug: string,
		scopeSlugs: string[],
	): Promise<void> {
		const tableName = context.escape.tableName('role_scope');
		const roleSlugColumn = context.escape.columnName('roleSlug');
		const scopeSlugColumn = context.escape.columnName('scopeSlug');

		for (const scopeSlug of scopeSlugs) {
			await insertScope(context, scopeSlug);
			await context.runQuery(
				`INSERT INTO ${tableName} (${roleSlugColumn}, ${scopeSlugColumn}) VALUES (:roleSlug, :scopeSlug)`,
				{ roleSlug, scopeSlug },
			);
		}
	}

	async function scopesOfRole(context: TestMigrationContext, roleSlug: string): Promise<string[]> {
		const tableName = context.escape.tableName('role_scope');
		const roleSlugColumn = context.escape.columnName('roleSlug');
		const scopeSlugColumn = context.escape.columnName('scopeSlug');

		const rows = await context.runQuery<RoleScopeRow[]>(
			`SELECT ${roleSlugColumn} AS "roleSlug", ${scopeSlugColumn} AS "scopeSlug" FROM ${tableName} WHERE ${roleSlugColumn} = :roleSlug`,
			{ roleSlug },
		);

		return rows.map((r) => r.scopeSlug).sort();
	}

	async function findScope(
		context: TestMigrationContext,
		slug: string,
	): Promise<{ slug: string } | null> {
		const tableName = context.escape.tableName('scope');
		const slugColumn = context.escape.columnName('slug');

		const rows = await context.runQuery<Array<Record<string, string>>>(
			`SELECT ${slugColumn} AS "slug" FROM ${tableName} WHERE ${slugColumn} = :slug`,
			{ slug },
		);

		return rows[0] ? (rows[0] as { slug: string }) : null;
	}

	/** Seeds a custom instance role with `scopes`, runs the migration, and returns the role's scopes afterwards. */
	async function migrateRole(
		slug: string,
		scopes: string[],
		roleData: Partial<RoleData> = {},
	): Promise<string[]> {
		const context = createTestMigrationContext(dataSource);
		await insertRole(context, {
			slug,
			displayName: slug,
			roleType: 'global',
			...roleData,
		});
		await grantScopes(context, slug, scopes);
		await context.queryRunner.release();

		await runSingleMigration(MIGRATION_NAME);
		dataSource = Container.get(DataSource);

		const postContext = createTestMigrationContext(dataSource);
		const result = await scopesOfRole(postContext, slug);
		await postContext.queryRunner.release();
		return result;
	}

	describe('up migration', () => {
		it('creates the scope when it does not exist', async () => {
			const context = createTestMigrationContext(dataSource);
			expect(await findScope(context, CHANGE_LOCALE)).toBeNull();
			await context.queryRunner.release();

			await runSingleMigration(MIGRATION_NAME);
			dataSource = Container.get(DataSource);

			const postContext = createTestMigrationContext(dataSource);
			expect(await findScope(postContext, CHANGE_LOCALE)).not.toBeNull();
			await postContext.queryRunner.release();
		});

		it('grants the scope to custom instance roles with "Manage users"', async () => {
			expect(await migrateRole('global:user-manager', [...MANAGE_USERS, 'workflow:list'])).toEqual(
				[CHANGE_LOCALE, ...MANAGE_USERS, 'workflow:list'].sort(),
			);
		});

		it('leaves custom instance roles with only a part of "Manage users" untouched', async () => {
			expect(await migrateRole('global:role-changer', ['user:changeRole', 'user:list'])).toEqual([
				'user:changeRole',
				'user:list',
			]);
		});

		it('leaves system roles untouched, since their scopes are reconciled on startup', async () => {
			expect(await migrateRole('global:admin', MANAGE_USERS, { systemRole: true })).toEqual(
				MANAGE_USERS,
			);
		});

		it('leaves project roles untouched', async () => {
			expect(await migrateRole('project:custom', MANAGE_USERS, { roleType: 'project' })).toEqual(
				MANAGE_USERS,
			);
		});

		it('does not duplicate the scope for roles that already have it', async () => {
			expect(await migrateRole('global:already-granted', [CHANGE_LOCALE, ...MANAGE_USERS])).toEqual(
				[CHANGE_LOCALE, ...MANAGE_USERS].sort(),
			);
		});
	});

	describe('down migration', () => {
		it('removes the scope and each grant of it, and up() grants it again', async () => {
			await migrateRole('global:user-manager', MANAGE_USERS);

			await undoLastSingleMigration();
			dataSource = Container.get(DataSource);

			const context = createTestMigrationContext(dataSource);
			expect(await scopesOfRole(context, 'global:user-manager')).toEqual(MANAGE_USERS);
			expect(await findScope(context, CHANGE_LOCALE)).toBeNull();
			await context.queryRunner.release();

			await runSingleMigration(MIGRATION_NAME);
			dataSource = Container.get(DataSource);

			const postContext = createTestMigrationContext(dataSource);
			expect(await scopesOfRole(postContext, 'global:user-manager')).toEqual(
				[CHANGE_LOCALE, ...MANAGE_USERS].sort(),
			);
			await postContext.queryRunner.release();
		});
	});
});
