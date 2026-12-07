import type { MigrationContext, ReversibleMigration } from '../migration-types';

export class IndexOpenSelfHealingResults1796637959688 implements ReversibleMigration {
	async up({ schemaBuilder: { createIndex }, escape }: MigrationContext) {
		const openFilter = `${escape.columnName('reviewState')} = 'open'`;
		await createIndex('self_healing_result', ['executionId'], false, undefined, openFilter);
		await createIndex('self_healing_result', ['workflowId'], false, undefined, openFilter);
	}

	async down({ schemaBuilder: { dropIndex } }: MigrationContext) {
		await dropIndex('self_healing_result', ['workflowId'], { skipIfMissing: true });
		await dropIndex('self_healing_result', ['executionId'], { skipIfMissing: true });
	}
}
