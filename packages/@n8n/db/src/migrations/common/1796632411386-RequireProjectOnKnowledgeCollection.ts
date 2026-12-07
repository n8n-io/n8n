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
 * A private collection gets a project: the personal project of the service
 * account of its agent. `projectId` becomes NOT NULL, and the owner CHECK no
 * longer requires an agent collection to have no project.
 *
 * No code writes a private collection before this migration, so the backfill
 * is a no-op; it covers a row that the old schema permits. A private collection
 * that cannot get the personal project of its agent is deleted with a warning,
 * so the NOT NULL does not block the start.
 *
 * On SQLite the three schema steps rebuild the table three times. It holds one
 * row for each collection.
 */
export class RequireProjectOnKnowledgeCollection1796632411386 implements ReversibleMigration {
	async up(context: MigrationContext) {
		const {
			schemaBuilder: { addNotNull },
			isPostgres,
		} = context;

		// The old CHECK rejects a private collection with a project: drop it before the backfill.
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
		// The old CHECK rejects a private collection with a project: the private
		// collections return to the old shape, with their files.
		await this.clearProjectOfPrivateCollections(context);
		await this.createOwnerCheck(context, this.ownerExpressionBefore(context));
		if (isPostgres) {
			await this.commentProjectIdColumn(context, projectIdCommentBefore);
		}
	}

	private ownerExpression({ escape, isSqlite }: MigrationContext) {
		const [kind, agentId, isGlobal] = ['kind', 'agentId', 'isGlobal'].map((columnName) =>
			escape.columnName(columnName),
		);
		const falseValue = isSqlite ? '0' : 'FALSE';
		return `((${kind} = 'agent') = (${agentId} IS NOT NULL)) AND (${agentId} IS NULL OR ${isGlobal} = ${falseValue})`;
	}

	/** As in `CreateKnowledgeCollectionTables`. */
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
	 * The personal project of the service account, as `getPersonalProjectForUser`
	 * finds it. The name is unique in a project, so a private collection whose
	 * name is taken there takes the name that the code gives a private collection.
	 * A row whose name is still taken keeps no project and is deleted below.
	 */
	private async backfillProjectOfPrivateCollections({ escape, runQuery }: MigrationContext) {
		const collections = escape.tableName(collectionTable);
		const [projectId, agentId, id, identityId, creatorId, type, name] = [
			'projectId',
			'agentId',
			'id',
			'identityId',
			'creatorId',
			'type',
			'name',
		].map((columnName) => escape.columnName(columnName));

		const personalProjectOfAgent = `SELECT MIN(p.${id}) FROM ${escape.tableName('project')} p
			INNER JOIN ${escape.tableName('agents')} a ON a.${identityId} = p.${creatorId}
			WHERE a.${id} = ${collections}.${agentId} AND p.${type} = 'personal'`;
		const nameTakenInThatProject = `EXISTS (
			SELECT 1 FROM ${collections} other
			WHERE other.${projectId} = (${personalProjectOfAgent}) AND other.${name} = ${collections}.${name}
		)`;

		await runQuery(
			`UPDATE ${collections} SET ${name} = 'agent-' || ${agentId}
			WHERE ${projectId} IS NULL AND ${nameTakenInThatProject}`,
		);
		await runQuery(
			`UPDATE ${collections} SET ${projectId} = (${personalProjectOfAgent})
			WHERE ${projectId} IS NULL AND NOT ${nameTakenInThatProject}`,
		);
	}

	/** SQLite runs this migration with foreign keys off, so the dependent rows go first. The stored content stays. */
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
			`[${migrationName}] Deleting ${count} private knowledge collection(s) that cannot get the personal project of their agent (no such project, or the name is taken there), with their file and vector store rows`,
		);
		const matching = `SELECT ${escape.columnName('id')} FROM ${collections} WHERE ${condition}`;
		for (const dependentTable of dependentTables) {
			await runQuery(
				`DELETE FROM ${escape.tableName(dependentTable)} WHERE ${escape.columnName('knowledgeCollectionId')} IN (${matching})`,
			);
		}
		await runQuery(`DELETE FROM ${collections} WHERE ${condition}`);
	}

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
