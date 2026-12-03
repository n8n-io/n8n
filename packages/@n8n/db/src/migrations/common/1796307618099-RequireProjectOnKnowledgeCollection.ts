import { TableCheck } from '@n8n/typeorm';

import type { MigrationContext, ReversibleMigration } from '../migration-types';

const collectionTable = 'knowledge_collection';
const shareTable = 'shared_knowledge_collection';
const dependentTables = [
	shareTable,
	'knowledge_file',
	'knowledge_vector_store',
	'agent_knowledge_dependency',
];
const ownerCheck = 'knowledge_collection_owner';
const ownerRole = 'knowledgeCollection:owner';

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
 * No code writes a private collection before this migration, so the backfill
 * is a no-op on every instance. It is here for a row that the old schema
 * permits: a private collection gets the personal project of the service
 * account of its agent and an owner row in `shared_knowledge_collection`, as a
 * private collection that the code creates after this migration has. A private
 * collection whose agent has no such project cannot get a project, so it goes
 * with its rows, with a warning, instead of blocking the start of the instance.
 *
 * On SQLite each of the three schema steps rebuilds the table. The table holds
 * one row for each collection, so the copies are small.
 */
export class RequireProjectOnKnowledgeCollection1796307618099 implements ReversibleMigration {
	async up(context: MigrationContext) {
		const {
			schemaBuilder: { addNotNull },
			isPostgres,
		} = context;

		// The old CHECK rejects a private collection with a project, so it goes first.
		await this.dropOwnerCheck(context);
		await this.backfillProjectOfPrivateCollections(context);
		await this.deletePrivateCollectionsWithoutProject(context);
		await this.insertOwnerRowsOfPrivateCollections(context);
		await addNotNull(collectionTable, 'projectId', { recreatesOnSqlite: true });
		await this.createOwnerCheck(context, this.ownerExpression(context));
		if (isPostgres) {
			await this.commentProjectIdColumn(context, projectIdComment);
		}
	}

	async down(context: MigrationContext) {
		const {
			schemaBuilder: { dropNotNull },
			isPostgres,
		} = context;

		await this.dropOwnerCheck(context);
		await dropNotNull(collectionTable, 'projectId', { recreatesOnSqlite: true });
		// The old CHECK rejects a private collection with a project, so the private
		// collections return to the shape before this migration: no project and no
		// owner row. Their files, stores and dependency rows stay, and `up()` gives
		// them the project and the owner row again.
		await this.clearProjectOfPrivateCollections(context);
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
	 * Gives each private collection without a project the personal project of
	 * the service account of its agent (`project.type = 'personal'` and
	 * `project.creatorId = agents.identityId`, as `getPersonalProjectForUser`).
	 */
	private async backfillProjectOfPrivateCollections({ escape, runQuery }: MigrationContext) {
		const collections = escape.tableName(collectionTable);
		const [projectId, agentId, id, identityId, creatorId, type] = [
			'projectId',
			'agentId',
			'id',
			'identityId',
			'creatorId',
			'type',
		].map((columnName) => escape.columnName(columnName));

		await runQuery(
			`UPDATE ${collections} SET ${projectId} = (
				SELECT MIN(p.${id}) FROM ${escape.tableName('project')} p
				INNER JOIN ${escape.tableName('agents')} a ON a.${identityId} = p.${creatorId}
				WHERE a.${id} = ${collections}.${agentId} AND p.${type} = 'personal'
			) WHERE ${projectId} IS NULL`,
		);
	}

	/**
	 * Deletes the private collections that the backfill could not resolve, with
	 * their rows in the four dependent tables. SQLite runs this migration with
	 * foreign keys off, so the cascade does not fire and the dependent rows go
	 * first. Their stored content stays: no module code runs in a migration.
	 */
	private async deletePrivateCollectionsWithoutProject({
		escape,
		runQuery,
		logger,
		migrationName,
	}: MigrationContext) {
		const collections = escape.tableName(collectionTable);
		const condition = `${escape.columnName('projectId')} IS NULL`;
		const [{ count }] = await runQuery<Array<{ count: number | string }>>(
			`SELECT COUNT(*) AS ${escape.columnName('count')} FROM ${collections} WHERE ${condition}`,
		);
		if (Number(count) === 0) return;

		logger.warn(
			`[${migrationName}] Deleting ${count} private knowledge collection(s) whose agent has no personal project, with their file and vector store rows`,
		);
		const matching = `SELECT ${escape.columnName('id')} FROM ${collections} WHERE ${condition}`;
		for (const dependentTable of dependentTables) {
			await runQuery(
				`DELETE FROM ${escape.tableName(dependentTable)} WHERE ${escape.columnName('knowledgeCollectionId')} IN (${matching})`,
			);
		}
		await runQuery(`DELETE FROM ${collections} WHERE ${condition}`);
	}

	/** Gives each private collection without an owner row one for its project. */
	private async insertOwnerRowsOfPrivateCollections({ escape, runQuery }: MigrationContext) {
		const [knowledgeCollectionId, projectId, role, id, kind] = [
			'knowledgeCollectionId',
			'projectId',
			'role',
			'id',
			'kind',
		].map((columnName) => escape.columnName(columnName));

		await runQuery(
			`INSERT INTO ${escape.tableName(shareTable)} (${knowledgeCollectionId}, ${projectId}, ${role})
			SELECT c.${id}, c.${projectId}, '${ownerRole}' FROM ${escape.tableName(collectionTable)} c
			WHERE c.${kind} = 'agent' AND NOT EXISTS (
				SELECT 1 FROM ${escape.tableName(shareTable)} s
				WHERE s.${knowledgeCollectionId} = c.${id} AND s.${role} = '${ownerRole}'
			)`,
		);
	}

	/** Removes the project and the share rows of each private collection: the shape before this migration. */
	private async clearProjectOfPrivateCollections({ escape, runQuery }: MigrationContext) {
		const collections = escape.tableName(collectionTable);
		const [kind, projectId, id, knowledgeCollectionId] = [
			'kind',
			'projectId',
			'id',
			'knowledgeCollectionId',
		].map((columnName) => escape.columnName(columnName));
		const privateCollections = `SELECT ${id} FROM ${collections} WHERE ${kind} = 'agent'`;

		await runQuery(
			`DELETE FROM ${escape.tableName(shareTable)} WHERE ${knowledgeCollectionId} IN (${privateCollections})`,
		);
		await runQuery(`UPDATE ${collections} SET ${projectId} = NULL WHERE ${kind} = 'agent'`);
	}

	private async commentProjectIdColumn({ escape, runQuery }: MigrationContext, comment: string) {
		await runQuery(
			`COMMENT ON COLUMN ${escape.tableName(collectionTable)}.${escape.columnName('projectId')} IS '${comment}'`,
		);
	}
}
