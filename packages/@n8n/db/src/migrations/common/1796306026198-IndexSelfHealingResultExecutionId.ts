import type { MigrationContext, ReversibleMigration } from '../migration-types';

export class IndexSelfHealingResultExecutionId1796306026198 implements ReversibleMigration {
	async up({ schemaBuilder: { createIndex } }: MigrationContext) {
		await createIndex('self_healing_result', ['executionId']);
	}

	async down({ schemaBuilder: { dropIndex } }: MigrationContext) {
		await dropIndex('self_healing_result', ['executionId'], { skipIfMissing: true });
	}
}
