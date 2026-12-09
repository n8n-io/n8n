import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * The credentials and workflows that a published agent can use, one row for
 * each entry of the agent config that uses them. A grant goes with its agent.
 * `resourceId` has no foreign key because it points to two tables. A grant
 * whose resource is deleted gives no access.
 */
export class CreateAgentResourceGrantsTable1796900000000 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, column } }: MigrationContext) {
		await createTable('agent_resource_grants')
			.withColumns(
				column('agentId').varchar(36).primary.comment('Agent that can use the resource'),
				column('resourceType').varchar(16).primary.comment('credential or workflow'),
				column('resourceId').varchar(36).primary.comment('Credential or workflow ID'),
				column('usageKey').varchar(255).primary.comment('Config entry that uses the resource'),
				column('access').varchar(16).notNull.comment('use or change'),
				column('grantedById').varchar(36).comment('User whose save created the grant'),
			)
			.withForeignKey('agentId', {
				tableName: 'agents',
				columnName: 'id',
				onDelete: 'CASCADE',
			})
			.withIndexOn(['resourceType', 'resourceId']).withTimestamps;
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		await dropTable('agent_resource_grants');
	}
}
