import { Table } from '@n8n/typeorm';
import type { MigrationInterface, QueryRunner } from '@n8n/typeorm';

const JOURNAL = 'workflow_step_journal';

/**
 * An executor stores extra data of a step run in the journal, such as the calls
 * of a chat model.
 *
 * The attempt and the round label an entry. They are not a key, so the table
 * has no unique index on them.
 *
 * Decision record: ADR-20261207-store-extra-step-data-in-an-append-only-journal
 * (n8n-io/n8n#43254).
 */
export class CreateWorkflowStepJournal1796688000000 implements MigrationInterface {
	async up(queryRunner: QueryRunner): Promise<void> {
		// No lock as in `down`: other transactions cannot see the new table, so the
		// foreign key takes the only lock that they can wait for, on
		// `workflow_execution`.
		await queryRunner.createTable(
			new Table({
				name: JOURNAL,
				columns: [
					{
						name: 'id',
						type: 'uuid',
						isPrimary: true,
						comment: 'Time-ordered. It orders the entries of one attempt of a step.',
					},
					{ name: 'execution_id', type: 'uuid' },
					// No foreign key to the step. A step is only deleted with its execution,
					// and the foreign key to the execution already deletes the entries then.
					// A step foreign key would also need a second index on `step_id`.
					{ name: 'step_id', type: 'uuid', comment: 'The step that wrote the entry.' },
					{
						name: 'attempt',
						type: 'int',
						comment: 'The attempt of the step in which the entry was written.',
					},
					{
						name: 'round',
						type: 'int',
						comment:
							'The round of the step in which the entry was written. 0 for a step without rounds.',
					},
					{
						name: 'payload',
						type: 'jsonb',
						comment: 'What the executor wrote. The engine does not read it.',
					},
					{
						name: 'created_at',
						type: 'timestamptz',
						precision: 3,
						default: 'CURRENT_TIMESTAMP(3)',
					},
				],
				indices: [
					{
						name: 'idx_workflow_step_journal_execution_id_id',
						columnNames: ['execution_id', 'id'],
					},
				],
				foreignKeys: [
					{
						name: 'fk_workflow_step_journal_execution',
						columnNames: ['execution_id'],
						referencedTableName: 'workflow_execution',
						referencedColumnNames: ['id'],
						onDelete: 'CASCADE',
					},
				],
			}),
		);
	}

	async down(queryRunner: QueryRunner): Promise<void> {
		// The cascade from a deleted execution locks `workflow_execution` first and
		// the journal second. The drop of the journal would lock them in the other
		// order, so the lock on `workflow_execution` comes first, in the mode that
		// the drop needs on it.
		await queryRunner.query('LOCK TABLE workflow_execution IN ACCESS EXCLUSIVE MODE');
		await queryRunner.dropTable(JOURNAL);
	}
}
