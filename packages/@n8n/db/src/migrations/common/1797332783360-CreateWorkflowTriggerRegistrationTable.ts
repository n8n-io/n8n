import type { MigrationContext, ReversibleMigration } from '../migration-types';

export class CreateWorkflowTriggerRegistrationTable1797332783360 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, createIndex, column }, tablePrefix }: MigrationContext) {
		await createTable('workflow_trigger_registration')
			.withColumns(
				column('workflowId').varchar(36).primary,
				column('nodeId').varchar(64).primary,
				column('registrationId').uuid.notNull.comment(
					'Random UUID made at each registration; the lease data carries it to match a lease to this row',
				),
				column('versionId').varchar(36).notNull,
				column('replicaCount')
					.int.notNull.default(1)
					.comment(
						'Number of leases the trigger runs as; 1 gives one lease keyed workflowId:nodeId',
					),
			)
			.withTimestamps.withForeignKey('workflowId', {
				tableName: 'workflow_entity',
				columnName: 'id',
				onDelete: 'CASCADE',
				name: `FK_${tablePrefix}workflow_trigger_registration_workflowId`,
			});
		await createIndex(
			'workflow_trigger_registration',
			['registrationId'],
			true,
			`IDX_${tablePrefix}wf_trigger_reg_registrationId`,
		);
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		await dropTable('workflow_trigger_registration');
	}
}
