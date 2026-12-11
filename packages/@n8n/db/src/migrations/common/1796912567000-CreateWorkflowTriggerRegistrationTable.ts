import { NODE_ID_MAX_LENGTH } from '@n8n/constants';

import type { MigrationContext, ReversibleMigration } from '../migration-types';

export class CreateWorkflowTriggerRegistrationTable1796912567000 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, createIndex, column }, tablePrefix }: MigrationContext) {
		await createTable('workflow_trigger_registration')
			.withColumns(
				column('workflowId').varchar(36).primary,
				column('nodeId').varchar(NODE_ID_MAX_LENGTH).primary,
				column('registrationId').uuid.notNull,
				column('versionId').varchar(36).notNull,
				column('replicaCount').int.notNull.default(1),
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
			'IDX_wf_trigger_reg_registrationId',
		);
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		await dropTable('workflow_trigger_registration');
	}
}
