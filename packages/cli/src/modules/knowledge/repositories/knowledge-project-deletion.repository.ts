import {
	BaseRepository,
	Project,
	Settings,
	TransactionRunner,
	type OperationContext,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import { DataSource, type EntityManager } from '@n8n/typeorm';

import { KnowledgeProjectBeingDeletedError } from '../collections/knowledge-project-being-deleted.error';

/**
 * Private TypeORM access for this repository. The code uses only `managerFor(ctx)`, which
 * returns the manager of the open transaction. Each query names its own entity, so the
 * queries below use the `project` and `settings` tables.
 *
 * See {@link BaseRepository} for why this class is a table and not a repository.
 */
class ProjectTable extends BaseRepository<Project> {
	constructor(dataSource: DataSource, transactions: TransactionRunner) {
		super(Project, dataSource.manager, transactions);
	}
}

/**
 * Marks a project as being deleted, so that no upload adds a collection file
 * after the delete has read the files of the project. The marker is a row of
 * the settings table, as in the agents module, with its own key. The marker
 * stays when the delete fails, so uploads stay refused until the delete runs again.
 */
@Service()
export class KnowledgeProjectDeletionRepository {
	private readonly table: ProjectTable;

	constructor(
		dataSource: DataSource,
		private readonly transactions: TransactionRunner,
	) {
		this.table = new ProjectTable(dataSource, transactions);
	}

	async beginDeletion(projectId: string, ctx: OperationContext = {}): Promise<void> {
		await this.transactions.run(ctx, async (ctx) => {
			const manager = this.table.managerFor(ctx);
			// The write lock waits for the uploads that already hold the read lock.
			const project = await manager.findOne(Project, {
				where: { id: projectId },
				lock: this.lockFor(manager, 'pessimistic_write'),
			});

			if (!project) {
				throw new NotFoundError('Project not found');
			}

			await manager.upsert(
				Settings,
				{
					key: this.projectIsBeingDeletedMarkerKey(projectId),
					value: 'true',
					loadOnStartup: false,
				},
				['key'],
			);
		});
	}

	/**
	 * Runs `write` in a transaction, if the project exists and no project delete has started.
	 * If not, it throws `KnowledgeProjectBeingDeletedError` and `write` does not run.
	 * A project delete that starts during `write` waits until `write` commits.
	 */
	async withWritableProject<T>(
		projectId: string,
		write: (ctx: OperationContext) => Promise<T>,
		ctx: OperationContext,
	): Promise<T> {
		return await this.transactions.run(ctx, async (ctx) => {
			const manager = this.table.managerFor(ctx);
			// The read lock makes the start of a project delete wait until the write commits.
			const project = await manager.findOne(Project, {
				where: { id: projectId },
				lock: this.lockFor(manager, 'pessimistic_read'),
			});

			const isBeingDeleted = await manager.existsBy(Settings, {
				key: this.projectIsBeingDeletedMarkerKey(projectId),
			});

			if (!project || isBeingDeleted) {
				throw new KnowledgeProjectBeingDeletedError();
			}

			return await write(ctx);
		});
	}

	/**
	 * Makes an upload to the collections of the project wait until the transaction ends.
	 * If the transaction deletes the project, the upload then finds no project and is refused.
	 * PostgreSQL needs a row lock for this. SQLite runs one write transaction at a time.
	 */
	async lockProject(projectId: string, ctx: OperationContext): Promise<void> {
		const manager = this.table.managerFor(ctx);
		await manager.findOne(Project, {
			select: { id: true },
			where: { id: projectId },
			lock: this.lockFor(manager, 'pessimistic_write'),
		});
	}

	async completeDeletion(projectId: string, ctx: OperationContext): Promise<void> {
		await this.table
			.managerFor(ctx)
			.delete(Settings, { key: this.projectIsBeingDeletedMarkerKey(projectId) });
	}

	private projectIsBeingDeletedMarkerKey(projectId: string): string {
		return `knowledge.projectDeletion.${projectId}`;
	}

	/** SQLite runs one write transaction at a time, so only PostgreSQL needs a row lock. */
	private lockFor(manager: EntityManager, mode: 'pessimistic_read' | 'pessimistic_write') {
		const isPostgres = manager.connection.options.type === 'postgres';
		return isPostgres ? { mode } : undefined;
	}
}
