import { TableCheck } from '@n8n/typeorm';

import type { MigrationContext, ReversibleMigration } from '../migration-types';

const table = 'knowledge_collection';
const check = 'knowledge_collection_owner';
/** The tables with a foreign key to `knowledge_collection`. */
const childTables = [
	'shared_knowledge_collection',
	'knowledge_file',
	'knowledge_vector_store',
	'agent_knowledge_dependency',
];

/**
 * Every knowledge collection gets a project. A private collection
 * (`kind = 'agent'`) goes in the personal project of the service account of
 * its agent, so access checks can find it through its project, as for a
 * shared collection.
 *
 * Before this migration, the owner check forbids a project on a private
 * collection, and no code writes a private collection. Thus no row has a NULL
 * `projectId`, and the migration changes only the schema.
 */
export class RequireProjectOnKnowledgeCollection1797867134159 implements ReversibleMigration {
	async up(context: MigrationContext) {
		const { kind, agentId, isGlobal, falseValue } = this.names(context);

		await this.dropOwnerCheck(context);
		await context.schemaBuilder.addNotNull(table, 'projectId', { recreatesOnSqlite: true });
		await this.createOwnerCheck(
			context,
			`((${kind} = 'agent') = (${agentId} IS NOT NULL)) AND (${agentId} IS NULL OR ${isGlobal} = ${falseValue})`,
		);
		await this.commentProjectId(
			context,
			'Home project of the collection. For a private collection, the personal project of the service account of its agent',
		);
	}

	async down(context: MigrationContext) {
		const { kind, agentId, projectId, isGlobal, falseValue } = this.names(context);

		await this.dropOwnerCheck(context);
		await this.deletePrivateCollections(context);
		await context.schemaBuilder.dropNotNull(table, 'projectId', { recreatesOnSqlite: true });
		await this.createOwnerCheck(
			context,
			`((${agentId} IS NULL) <> (${projectId} IS NULL)) AND ((${kind} = 'agent') = (${agentId} IS NOT NULL)) AND (${agentId} IS NULL OR ${isGlobal} = ${falseValue})`,
		);
		await this.commentProjectId(
			context,
			'Home project of a shared collection. NULL for an agent collection',
		);
	}

	private names({ escape, isSqlite }: MigrationContext) {
		return {
			kind: escape.columnName('kind'),
			agentId: escape.columnName('agentId'),
			projectId: escape.columnName('projectId'),
			isGlobal: escape.columnName('isGlobal'),
			falseValue: isSqlite ? '0' : 'FALSE',
		};
	}

	/**
	 * The old owner check forbids a project on a private collection, and a NULL
	 * project would make the next `up` fail. Thus `down` deletes the private
	 * collections. On SQLite the foreign keys are off, so no cascade runs: the
	 * rows that refer to a private collection go first.
	 */
	private async deletePrivateCollections({ runQuery, escape }: MigrationContext) {
		const privateIds = `SELECT ${escape.columnName('id')} FROM ${escape.tableName(table)} WHERE ${escape.columnName('kind')} = 'agent'`;

		for (const childTable of childTables) {
			await runQuery(
				`DELETE FROM ${escape.tableName(childTable)} WHERE ${escape.columnName('knowledgeCollectionId')} IN (${privateIds})`,
			);
		}
		await runQuery(
			`DELETE FROM ${escape.tableName(table)} WHERE ${escape.columnName('kind')} = 'agent'`,
		);
	}

	private async dropOwnerCheck({ queryRunner, tablePrefix }: MigrationContext) {
		await queryRunner.dropCheckConstraint(`${tablePrefix}${table}`, `CHK_${tablePrefix}${check}`);
	}

	private async createOwnerCheck(
		{ queryRunner, tablePrefix }: MigrationContext,
		expression: string,
	) {
		await queryRunner.createCheckConstraint(
			`${tablePrefix}${table}`,
			new TableCheck({ name: `CHK_${tablePrefix}${check}`, expression }),
		);
	}

	private async commentProjectId({ isPostgres, runQuery, escape }: MigrationContext, text: string) {
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${escape.tableName(table)}.${escape.columnName('projectId')} IS '${text}'`,
			);
		}
	}
}
