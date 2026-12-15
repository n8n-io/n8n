import { Table, TableColumn, TableForeignKey } from '@n8n/typeorm';
import type { MigrationInterface, QueryRunner } from '@n8n/typeorm';

const EXECUTIONS = 'workflow_execution';
const METADATA = 'workflow_execution_metadata';

/**
 * Adds key-value metadata to executions, and a flag that keeps an execution
 * out of automatic pruning.
 *
 * The `scope` column keeps the writers apart: `runtime` is for data that the
 * workflow writes while it runs, `host` is for data that the host writes about
 * the execution (for n8n: votes and tags). A key with many values has one row
 * for each value.
 *
 * The flag has a constant default, so PostgreSQL adds it without a table rewrite.
 */
export class CreateWorkflowExecutionMetadata1796300000000 implements MigrationInterface {
	async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.addColumn(
			EXECUTIONS,
			new TableColumn({
				name: 'exclude_from_pruning',
				type: 'boolean',
				default: false,
				isNullable: false,
				comment:
					'When true, automatic pruning skips this execution. Set while the execution has host metadata.',
			}),
		);

		await queryRunner.createTable(
			new Table({
				name: METADATA,
				columns: [
					{ name: 'execution_id', type: 'uuid', isPrimary: true },
					{
						name: 'scope',
						type: 'varchar',
						length: '16',
						isPrimary: true,
						comment:
							"Who wrote the row: 'runtime' (the workflow) or 'host' (the host, about the run).",
					},
					{ name: 'key', type: 'varchar', length: '64', isPrimary: true },
					{ name: 'value', type: 'varchar', length: '255', isPrimary: true },
					{ name: 'created_at', type: 'timestamptz', precision: 3, default: 'now()' },
				],
				checks: [
					{
						name: 'chk_workflow_execution_metadata_scope',
						expression: "scope IN ('runtime', 'host')",
					},
				],
			}),
		);

		await queryRunner.createForeignKey(
			METADATA,
			new TableForeignKey({
				name: 'fk_workflow_execution_metadata_execution',
				columnNames: ['execution_id'],
				referencedTableName: EXECUTIONS,
				referencedColumnNames: ['id'],
				onDelete: 'CASCADE',
			}),
		);

		// Serves the list filter, the delete of one value and the count of each value.
		await queryRunner.query(
			`CREATE INDEX idx_workflow_execution_metadata_scope_key_value
			 ON ${METADATA} (scope, key, value, execution_id)`,
		);
	}

	async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.dropTable(METADATA);
		await queryRunner.dropColumn(EXECUTIONS, 'exclude_from_pruning');
	}
}
