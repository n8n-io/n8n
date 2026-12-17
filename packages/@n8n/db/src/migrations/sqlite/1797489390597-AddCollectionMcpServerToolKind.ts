import { UnexpectedError } from '@n8n/errors';

import { AddCollectionMcpServerToolKind1797489390597 as BaseMigration } from '../common/1797489390597-AddCollectionMcpServerToolKind';
import type { MigrationContext } from '../migration-types';

export class AddCollectionMcpServerToolKind1797489390597 extends BaseMigration {
	// A rebuild of the tool table must not clear the tool IDs in the call log.
	withFKsDisabled = true as const;

	protected override async replaceKindCheck(
		{ queryRunner, tablePrefix, escape }: MigrationContext,
		table: string,
		column: string,
		kinds: string[],
	) {
		const tableName = `${tablePrefix}${table}`;
		const loaded = await queryRunner.getTable(tableName);
		const checkName = `CHK_${tableName}_${column}`;
		const check = loaded?.checks.find(({ name }) => name === checkName);
		if (!loaded || !check) throw new UnexpectedError(`Check "${checkName}" not found`);

		// Remove the old check from the loaded definition, then rebuild the table only once.
		loaded.removeCheckConstraint(check);
		check.expression = `${escape.columnName(column)} IN (${kinds.map((kind) => `'${kind}'`).join(', ')})`;
		await queryRunner.createCheckConstraint(loaded, check);
	}
}
