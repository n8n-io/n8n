import { TableColumn } from '@n8n/typeorm';
import type { MigrationInterface, QueryRunner } from '@n8n/typeorm';

const TABLE = 'workflow_execution';
const COLUMN = 'retained';

/**
 * Marks an execution as protected from automatic pruning (e.g. when the host
 * attaches an annotation or otherwise pins the execution).
 *
 * Constant default `false`, so PostgreSQL adds the column without rewriting the table.
 */
export class AddRetainedToWorkflowExecution1796250000000 implements MigrationInterface {
	async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.addColumn(
			TABLE,
			new TableColumn({
				name: COLUMN,
				type: 'boolean',
				default: false,
				isNullable: false,
				comment: 'When true, automatic execution pruning skips this execution.',
			}),
		);
	}

	async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.dropColumn(TABLE, COLUMN);
	}
}
