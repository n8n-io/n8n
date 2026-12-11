import type { MigrationContext, ReversibleMigration } from '../migration-types';

const oldType = 'braveSearchApi';
const newType = 'instanceAiBraveSearchApi';
const braveSearchPackage = '@brave/n8n-nodes-brave-search';

/**
 * Core added the `braveSearchApi` credential type for n8n Assistant and Agents after the
 * verified Brave Search community package used the name. n8n does not install a package
 * that declares an existing credential type, so the core type is now `instanceAiBraveSearchApi`.
 *
 * Instance credentials always move: only n8n Assistant makes them, and workflows cannot use them.
 * Project credentials move only when the Brave Search package is not installed. When it is
 * installed, a project credential can belong to the nodes of the package, so it keeps the old
 * type. n8n Assistant and Agents also accept the old type.
 */
export class RenameInstanceAiBraveSearchCredentialType1796920298272 implements ReversibleMigration {
	async up(ctx: MigrationContext) {
		const { escape, runQuery } = ctx;
		const credentials = escape.tableName('credentials_entity');
		const type = escape.columnName('type');
		const usageScope = escape.columnName('usageScope');

		await runQuery(
			`UPDATE ${credentials} SET ${type} = '${newType}' WHERE ${type} = '${oldType}' AND ${usageScope} = 'instance'`,
		);

		if (await this.isBraveSearchPackageInstalled(ctx)) return;

		await runQuery(`UPDATE ${credentials} SET ${type} = '${newType}' WHERE ${type} = '${oldType}'`);
	}

	/** Every credential of the new type had the old type before, so this loses no data. */
	async down({ escape, runQuery }: MigrationContext) {
		const credentials = escape.tableName('credentials_entity');
		const type = escape.columnName('type');

		await runQuery(`UPDATE ${credentials} SET ${type} = '${oldType}' WHERE ${type} = '${newType}'`);
	}

	private async isBraveSearchPackageInstalled({ escape, runQuery }: MigrationContext) {
		const rows = await runQuery<Array<{ packageName: string }>>(
			`SELECT ${escape.columnName('packageName')} FROM ${escape.tableName('installed_packages')} WHERE ${escape.columnName('packageName')} = '${braveSearchPackage}'`,
		);
		return rows.length > 0;
	}
}
