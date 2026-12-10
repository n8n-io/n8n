import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * The resources that a published agent can use, one row for each entry of the
 * agent config that uses them. The personal project of the agent's account
 * owns the rows, so they go with the account. `resourceId` has no foreign key
 * because it points to several tables. A connection whose resource is deleted
 * gives no access.
 */
export class CreateAgentConnectionsTable1796900000000 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, column } }: MigrationContext) {
		await createTable('agent_connections')
			.withColumns(
				column('projectId')
					.varchar(36)
					.primary.comment('Personal project of the agent account that can use the resource'),
				column('resourceType')
					.varchar(16)
					.primary.comment('credential, workflow, dataTable or agent'),
				column('resourceId').varchar(36).primary.comment('ID of the resource'),
				column('usageKey').varchar(255).primary.comment('Config entry that uses the resource'),
				column('access').varchar(16).notNull.comment('use or change'),
				column('createdById').varchar(36).comment('User whose save created the connection'),
			)
			.withForeignKey('projectId', {
				tableName: 'project',
				columnName: 'id',
				onDelete: 'CASCADE',
			})
			.withIndexOn(['resourceType', 'resourceId']).withTimestamps;
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		await dropTable('agent_connections');
	}
}
