import { TableCheck } from '@n8n/typeorm';

import type { MigrationContext, ReversibleMigration } from '../migration-types';

const collectionTable = 'knowledge_collection';
const dependentTables = [
	'shared_knowledge_collection',
	'knowledge_file',
	'knowledge_vector_store',
	'agent_knowledge_dependency',
];
const ownerCheck = 'knowledge_collection_owner';

const projectIdCommentBefore = 'Home project of a shared collection. NULL for an agent collection';
const projectIdComment =
	'Home project of a shared collection. For a private collection, the personal project of the service account of its agent';

/**
 * Gives the private collection of an agent a project: the personal project of
 * the service account of the agent. `projectId` becomes NOT NULL, and the owner
 * CHECK no longer requires a private collection to have no project. The CHECK
 * still ties the kind 'agent' to `agentId` and keeps a private collection
 * local.
 *
 * No code writes a private collection before this migration, so no row needs a
 * backfill. The delete in `up()` only keeps a hand-made row from blocking the
 * NOT NULL, and so the start of the instance.
 *
 * On SQLite each of the three schema steps rebuilds the table. The table holds
 * one row for each collection, so the copies are small.
 */
export class RequireProjectOnKnowledgeCollection1796307618099 implements ReversibleMigration {
	async up(context: MigrationContext) {
		const {
			schemaBuilder: { addNotNull },
			escape,
			isPostgres,
		} = context;

		await this.deleteCollections(context, `${escape.columnName('projectId')} IS NULL`);
		await this.dropOwnerCheck(context);
		await addNotNull(collectionTable, 'projectId', { recreatesOnSqlite: true });
		await this.createOwnerCheck(context, this.ownerExpression(context));
		if (isPostgres) {
			await this.commentProjectIdColumn(context, projectIdComment);
		}
	}

	async down(context: MigrationContext) {
		const {
			schemaBuilder: { dropNotNull },
			escape,
			isPostgres,
		} = context;

		// The old CHECK rejects a private collection with a project, so the private
		// collections go, with their file, store, share and dependency rows. The
		// code before this migration reads none of them. Their stored content stays,
		// as after the `down()` of `CreateKnowledgeCollectionTables`: no module code
		// runs before a migration revert.
		await this.deleteCollections(context, `${escape.columnName('kind')} = 'agent'`);
		await this.dropOwnerCheck(context);
		await dropNotNull(collectionTable, 'projectId', { recreatesOnSqlite: true });
		await this.createOwnerCheck(context, this.ownerExpressionBefore(context));
		if (isPostgres) {
			await this.commentProjectIdColumn(context, projectIdCommentBefore);
		}
	}

	/** The new rule: the kind 'agent' means an agent owns the collection, and it is not global. */
	private ownerExpression({ escape, isSqlite }: MigrationContext) {
		const [kind, agentId, isGlobal] = ['kind', 'agentId', 'isGlobal'].map((columnName) =>
			escape.columnName(columnName),
		);
		const falseValue = isSqlite ? '0' : 'FALSE';
		return `((${kind} = 'agent') = (${agentId} IS NOT NULL)) AND (${agentId} IS NULL OR ${isGlobal} = ${falseValue})`;
	}

	/** The rule of `CreateKnowledgeCollectionTables`: a project or an agent owns the collection, not both. */
	private ownerExpressionBefore(context: MigrationContext) {
		const { escape } = context;
		const [agentId, projectId] = ['agentId', 'projectId'].map((columnName) =>
			escape.columnName(columnName),
		);
		return `((${agentId} IS NULL) <> (${projectId} IS NULL)) AND ${this.ownerExpression(context)}`;
	}

	private async dropOwnerCheck({ queryRunner, tablePrefix }: MigrationContext) {
		await queryRunner.dropCheckConstraint(
			`${tablePrefix}${collectionTable}`,
			`CHK_${tablePrefix}${ownerCheck}`,
		);
	}

	private async createOwnerCheck(
		{ queryRunner, tablePrefix }: MigrationContext,
		expression: string,
	) {
		await queryRunner.createCheckConstraint(
			`${tablePrefix}${collectionTable}`,
			new TableCheck({ name: `CHK_${tablePrefix}${ownerCheck}`, expression }),
		);
	}

	/**
	 * Deletes the collections that match `condition`, with their rows in the four
	 * dependent tables. SQLite runs this migration with foreign keys off, so the
	 * cascade does not fire and the dependent rows go first.
	 */
	private async deleteCollections({ escape, runQuery }: MigrationContext, condition: string) {
		const collections = escape.tableName(collectionTable);
		const matching = `SELECT ${escape.columnName('id')} FROM ${collections} WHERE ${condition}`;
		for (const dependentTable of dependentTables) {
			await runQuery(
				`DELETE FROM ${escape.tableName(dependentTable)} WHERE ${escape.columnName('knowledgeCollectionId')} IN (${matching})`,
			);
		}
		await runQuery(`DELETE FROM ${collections} WHERE ${condition}`);
	}

	private async commentProjectIdColumn({ escape, runQuery }: MigrationContext, comment: string) {
		await runQuery(
			`COMMENT ON COLUMN ${escape.tableName(collectionTable)}.${escape.columnName('projectId')} IS '${comment}'`,
		);
	}
}
