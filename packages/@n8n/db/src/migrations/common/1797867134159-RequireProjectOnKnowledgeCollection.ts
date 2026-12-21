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
 * collection, and no code writes a private collection. Thus no row should have
 * a NULL `projectId`. If a row has one, `up` deletes it with a warning, so the
 * NOT NULL cannot stop the start.
 */
export class RequireProjectOnKnowledgeCollection1797867134159 implements ReversibleMigration {
	async up(context: MigrationContext) {
		const { kind, agentId, isGlobal, falseValue } = this.names(context);

		await this.dropOwnerCheck(context);
		await this.deleteCollectionsWithoutProject(context);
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
		// The old check forbids a project on a private collection.
		await this.deleteCollections(context, `${kind} = 'agent'`);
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
	 * Only a private collection can have a NULL project. No code reads such a
	 * collection, so `up` deletes it.
	 */
	private async deleteCollectionsWithoutProject(context: MigrationContext) {
		const { runQuery, escape, logger, migrationName } = context;
		const condition = `${escape.columnName('projectId')} IS NULL`;
		const [{ count }] = await runQuery<Array<{ count: number | string }>>(
			`SELECT COUNT(*) AS ${escape.columnName('count')} FROM ${escape.tableName(table)} WHERE ${condition}`,
		);
		if (Number(count) === 0) {
			return;
		}

		logger.warn(
			`[${migrationName}] Deleting ${count} private knowledge collection(s) without a project`,
		);
		await this.deleteCollections(context, condition);
	}

	/**
	 * On SQLite the foreign keys are off, so no cascade runs: the rows that refer
	 * to a collection go first.
	 */
	private async deleteCollections({ runQuery, escape }: MigrationContext, condition: string) {
		const ids = `SELECT ${escape.columnName('id')} FROM ${escape.tableName(table)} WHERE ${condition}`;

		for (const childTable of childTables) {
			await runQuery(
				`DELETE FROM ${escape.tableName(childTable)} WHERE ${escape.columnName('knowledgeCollectionId')} IN (${ids})`,
			);
		}
		await runQuery(`DELETE FROM ${escape.tableName(table)} WHERE ${condition}`);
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
