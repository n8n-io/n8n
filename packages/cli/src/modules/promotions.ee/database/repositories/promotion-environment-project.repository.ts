import type { PromotionDirection } from '@n8n/api-types';
import {
	BaseRepository,
	isForeignKeyConstraintError,
	isUniqueConstraintError,
	type OperationContext,
	Project,
	TransactionRunner,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { PromotionEnvironmentProject } from '../entities/promotion-environment-project.entity';
import { PromotionConflictError } from '../promotion-conflict.error';

@Service()
export class PromotionEnvironmentProjectRepository extends BaseRepository<PromotionEnvironmentProject> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(PromotionEnvironmentProject, dataSource.manager, transactionRunner);
	}

	/**
	 * Loads the link with its environment and provider in one query, so an edit
	 * that lands between two reads cannot pair old credentials with a new remote.
	 */
	async findForProject(
		projectId: string,
		direction: PromotionDirection,
	): Promise<PromotionEnvironmentProject | null> {
		return await this.findOne({
			where: { projectId, direction },
			relations: { environment: { provider: true } },
		});
	}

	/**
	 * Links a project without changing an existing link. Concurrent inserts race on
	 * the (projectId, direction) primary key, and the losers read the link that won.
	 * A link held by another environment is a conflict; the same link again reports
	 * `created: false`. Returns null when the environment or the project is gone.
	 *
	 * An environment links one project, and no index enforces it. Callers must hold the lock of
	 * the environment and check that it links no other project before they call this.
	 */
	async linkProject(
		projectId: string,
		environmentId: string,
		direction: PromotionDirection,
	): Promise<{ link: PromotionEnvironmentProject; created: boolean } | null> {
		const link = this.create({ projectId, environmentId, direction });
		try {
			await this.insert(link);
			return { link, created: true };
		} catch (error) {
			if (isForeignKeyConstraintError(error)) return null;
			if (!isUniqueConstraintError(error)) throw error;
		}
		const stored = await this.findOneByOrFail({ projectId, direction });
		if (stored.environmentId !== environmentId) {
			throw new PromotionConflictError(
				`This project already has a ${direction} promotion environment`,
			);
		}
		return { link: stored, created: false };
	}

	/**
	 * Deletes by both keys, so a link reassigned after the caller's read survives.
	 * Returns 0 when the link no longer belongs to this environment.
	 */
	async unlinkProject(projectId: string, environmentId: string): Promise<number> {
		const result = await this.delete({ projectId, environmentId });
		return result.affected ?? 0;
	}

	async findProjectIdsByEnvironment(environmentId: string): Promise<string[]> {
		const rows = await this.find({
			where: { environmentId },
			select: { projectId: true },
			order: { projectId: 'ASC' },
		});
		return rows.map((row) => row.projectId);
	}

	async lockProjectIdsForEnvironmentDelete(
		environmentId: string,
		ctx: OperationContext,
	): Promise<string[]> {
		const manager = this.managerFor(ctx);
		const rows = await manager.find(PromotionEnvironmentProject, {
			select: { projectId: true },
			where: { environmentId },
			order: { projectId: 'ASC' },
			// SQLite cannot lock rows.
			lock:
				manager.connection.options.type === 'postgres' ? { mode: 'pessimistic_write' } : undefined,
		});
		return rows.map((row) => row.projectId);
	}

	async findProjectIdsWithOwnEnvironment(direction: PromotionDirection): Promise<string[]> {
		const rows = await this.find({ where: { direction }, select: { projectId: true } });
		return rows.map((row) => row.projectId);
	}

	/** Joins the team project of each link for its name, ordered by project ID. */
	async findLinksByEnvironmentIds(
		environmentIds: string[],
	): Promise<Array<{ environmentId: string; projectId: string; projectName: string }>> {
		if (environmentIds.length === 0) return [];
		return await this.createQueryBuilder('link')
			.innerJoin(Project, 'project', 'project.id = link.projectId AND project.type = :type', {
				type: 'team',
			})
			.select('link.environmentId', 'environmentId')
			.addSelect('link.projectId', 'projectId')
			.addSelect('project.name', 'projectName')
			.where('link.environmentId IN (:...environmentIds)', { environmentIds })
			.orderBy('link.projectId', 'ASC')
			.getRawMany();
	}
}
