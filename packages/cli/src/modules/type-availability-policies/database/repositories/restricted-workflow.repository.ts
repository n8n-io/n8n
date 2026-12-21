import {
	BaseRepository,
	CredentialsEntity,
	type CredentialDependencyInfo,
	SharedWorkflow,
	TransactionRunner,
	WorkflowDependency,
	WorkflowEntity,
	type OperationContext,
	type WorkflowIdsQuery,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, type SelectQueryBuilder } from '@n8n/typeorm';

import {
	bindStringList,
	inBoundStringList,
	restrictedTypeMatch,
	type RestrictedTypes,
} from './restricted-type-match';
import { runningVersionRows } from './running-version-rows';

const DISABLED_KEY = 'disabled' satisfies keyof CredentialDependencyInfo;

class WorkflowDependencyTable extends BaseRepository<WorkflowDependency> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(WorkflowDependency, dataSource.manager, transactionRunner);
	}
}

@Service()
export class RestrictedWorkflowRepository {
	private readonly table: WorkflowDependencyTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new WorkflowDependencyTable(dataSource, transactionRunner);
	}

	async findRunningNodeTypes(ctx: OperationContext): Promise<string[]> {
		const rows = await this.runningDependencies(ctx, 'usedNode', 'nodeType')
			.select('usedNode.dependencyKey', 'nodeType')
			.distinct(true)
			.getRawMany<{ nodeType: string }>();

		return rows.map(({ nodeType }) => nodeType);
	}

	/**
	 * The types of the credentials that the running version of each workflow uses. A credential
	 * that no longer exists has no type, so it is not here. The query starts from the credentials,
	 * because there are fewer credentials than index rows that use them.
	 */
	async findRunningCredentialTypes(ctx: OperationContext): Promise<string[]> {
		const rows = await this.runningCredentials(ctx)
			.select('credential.type', 'credentialType')
			.distinct(true)
			.getRawMany<{ credentialType: string }>();

		return rows.map(({ credentialType }) => credentialType);
	}

	/** The workflows whose running version uses a node type that the owner project's policy denies. */
	restrictedNodeWorkflowIdsQuery(
		restricted: RestrictedTypes,
		ctx: OperationContext,
	): WorkflowIdsQuery {
		const rows = this.runningDependencies(ctx, 'restrictedNode', 'nodeType');

		return this.restrictedWorkflowIdsQuery(rows, 'restrictedNode', 'restrictedNode.dependencyKey', {
			restricted,
			ctx,
		});
	}

	/** The workflows whose running version uses a credential of a type that the owner project's policy denies. */
	restrictedCredentialWorkflowIdsQuery(
		restricted: RestrictedTypes,
		ctx: OperationContext,
	): WorkflowIdsQuery {
		const rows = this.runningDependencies(ctx, 'restrictedCredential', 'credentialId').innerJoin(
			CredentialsEntity,
			'restrictedCredentialEntity',
			'restrictedCredentialEntity.id = restrictedCredential.dependencyKey',
		);

		return this.restrictedWorkflowIdsQuery(
			rows,
			'restrictedCredential',
			'restrictedCredentialEntity.type',
			{ restricted, ctx },
		);
	}

	/**
	 * The workflows whose running version uses a credential id with no credential, on a node
	 * that is not disabled. A delete removes the credential row, but not the index rows of the
	 * workflows that use it. A run skips a disabled node, so its credential does not stop the run.
	 */
	missingCredentialWorkflowIdsQuery(ctx: OperationContext): WorkflowIdsQuery {
		const subQuery = this.runningDependencies(ctx, 'missingCredential', 'credentialId')
			.select('missingCredential.workflowId')
			.leftJoin(
				CredentialsEntity,
				'missingCredentialEntity',
				'missingCredentialEntity.id = missingCredential.dependencyKey',
			)
			.andWhere('missingCredentialEntity.id IS NULL')
			.andWhere(this.onEnabledNode('missingCredential', ctx));

		return { query: subQuery.getQuery(), parameters: subQuery.getParameters() };
	}

	/** The credentials that the running version of a workflow uses, except private ones. */
	async findRunningCredentials(ctx: OperationContext): Promise<CredentialsEntity[]> {
		return await this.runningCredentials(ctx)
			.select(['credential.id', 'credential.name', 'credential.type', 'credential.data'])
			.andWhere('credential.isResolvable = :isResolvable', { isResolvable: false })
			.getMany();
	}

	/** The workflows whose running version uses one of the credentials. */
	credentialNeedsSetupWorkflowIdsQuery(
		credentialIds: string[],
		ctx: OperationContext,
	): WorkflowIdsQuery {
		const isPostgres = this.isPostgres(ctx);
		const subQuery = this.runningDependencies(ctx, 'setupCredential', 'credentialId')
			.select('setupCredential.workflowId')
			.andWhere(
				`setupCredential.dependencyKey ${inBoundStringList(isPostgres, 'setupCredentialIds')}`,
				{ setupCredentialIds: bindStringList(isPostgres, credentialIds) },
			);

		return { query: subQuery.getQuery(), parameters: subQuery.getParameters() };
	}

	/** The credentials, as `credential`, that the running version of a workflow uses. */
	private runningCredentials(ctx: OperationContext) {
		const usedIds = this.runningDependencies(ctx, 'usedCredential', 'credentialId').select(
			'usedCredential.dependencyKey',
		);

		return this.table
			.managerFor(ctx)
			.createQueryBuilder(CredentialsEntity, 'credential')
			.where(`credential.id IN (${usedIds.getQuery()})`);
	}

	/**
	 * The index rows of the running version of each workflow, with `alias` for the rows and
	 * `${alias}Workflow` for their workflow. The dependency type is in the SQL and binds no
	 * parameter, so each query that uses another alias binds parameter names of its own.
	 */
	private runningDependencies(
		ctx: OperationContext,
		alias: string,
		dependencyType: 'nodeType' | 'credentialId',
	) {
		const workflow = `${alias}Workflow`;

		return this.table
			.managerFor(ctx)
			.createQueryBuilder(WorkflowDependency, alias)
			.innerJoin(WorkflowEntity, workflow, `${workflow}.id = ${alias}.workflowId`)
			.where(`${alias}.dependencyType = '${dependencyType}'`)
			.andWhere(runningVersionRows(alias, workflow));
	}

	/**
	 * Keeps the rows whose type the policy of the workflow's owner project denies. The alias of
	 * the rows is also the prefix of every parameter, so the queries of two causes can share one
	 * `UNION ALL`.
	 */
	private restrictedWorkflowIdsQuery(
		rows: SelectQueryBuilder<WorkflowDependency>,
		alias: string,
		typeColumn: string,
		{ restricted, ctx }: { restricted: RestrictedTypes; ctx: OperationContext },
	): WorkflowIdsQuery {
		const owner = `${alias}Owner`;
		const { condition, parameters } = restrictedTypeMatch(restricted, {
			isPostgres: this.isPostgres(ctx),
			projectColumn: `${owner}.projectId`,
			typeColumn,
			parameterPrefix: alias,
		});
		const subQuery = rows
			.select(`${alias}.workflowId`)
			.innerJoin(
				SharedWorkflow,
				owner,
				`${owner}.workflowId = ${alias}.workflowId AND ${owner}.role = 'workflow:owner'`,
			)
			.andWhere(condition, parameters);

		return { query: subQuery.getQuery(), parameters: subQuery.getParameters() };
	}

	/** Keeps the rows that the index did not flag as rows of a disabled node. */
	private onEnabledNode(alias: string, ctx: OperationContext): string {
		// The space before `->>` lets TypeORM quote the column name.
		return this.isPostgres(ctx)
			? `${alias}.dependencyInfo ->> '${DISABLED_KEY}' IS NULL`
			: `json_extract(${alias}.dependencyInfo, '$.${DISABLED_KEY}') IS NULL`;
	}

	private isPostgres(ctx: OperationContext): boolean {
		return this.table.managerFor(ctx).connection.options.type === 'postgres';
	}
}
