import { Service } from '@n8n/di';
import { DataSource, In, type Repository } from '@n8n/typeorm';
import type { AnnotationVote } from 'n8n-workflow';

import { AnnotationTagMappingV2, ExecutionAnnotationV2 } from '../entities';

export interface ExecutionAnnotationV2Filter {
	workflowIds?: readonly string[] | 'all';
	annotationTags?: string[];
	vote?: AnnotationVote;
	beforeExecutionId?: string;
	limit?: number;
}

export interface SerializedExecutionAnnotationV2 {
	vote: AnnotationVote | null;
	tags: Array<{ id: string; name: string }>;
}

export interface UpsertAnnotationV2Result {
	/** True when the resulting annotation has no vote, no note, and no tags (and was deleted). */
	isEmpty: boolean;
}

@Service()
export class ExecutionAnnotationV2Repository {
	private readonly repo: Repository<ExecutionAnnotationV2>;

	constructor(private readonly dataSource: DataSource) {
		this.repo = dataSource.getRepository(ExecutionAnnotationV2);
	}

	async upsertWithTags(
		executionId: string,
		workflowId: string,
		updateData: { vote?: AnnotationVote | null; note?: string | null; tags?: string[] },
	): Promise<UpsertAnnotationV2Result> {
		return await this.dataSource.manager.transaction(async (tx) => {
			const annotationRepo = tx.getRepository(ExecutionAnnotationV2);

			// Atomic upsert avoids PK races when two requests annotate an execution concurrently.
			const upsertPayload: Partial<ExecutionAnnotationV2> & {
				executionId: string;
				workflowId: string;
			} = {
				executionId,
				workflowId,
				...(updateData.vote !== undefined ? { vote: updateData.vote } : {}),
				...(updateData.note !== undefined ? { note: updateData.note } : {}),
			};
			await annotationRepo.upsert(upsertPayload, ['executionId']);

			if (updateData.tags !== undefined) {
				const uniqueTagIds = [...new Set(updateData.tags)];
				await tx.delete(AnnotationTagMappingV2, { executionId });
				if (uniqueTagIds.length > 0) {
					await tx.insert(
						AnnotationTagMappingV2,
						uniqueTagIds.map((tagId) => ({ executionId, tagId })),
					);
				}
			}

			// If the annotation now has no vote, no note, and no tags, delete the empty row
			// so the execution can be un-retained for automatic pruning.
			const current = await annotationRepo.findOne({
				where: { executionId },
				relations: ['tags'],
			});
			const isEmpty =
				!current ||
				(current.vote === null &&
					(current.note === null || current.note === '') &&
					(current.tags?.length ?? 0) === 0);

			if (isEmpty && current) {
				await annotationRepo.delete({ executionId });
			}

			return { isEmpty };
		});
	}

	async findWithTags(executionId: string): Promise<ExecutionAnnotationV2 | null> {
		return await this.repo.findOne({
			where: { executionId },
			relations: ['tags'],
		});
	}

	async findByExecutionIds(
		executionIds: string[],
	): Promise<Map<string, SerializedExecutionAnnotationV2>> {
		const result = new Map<string, SerializedExecutionAnnotationV2>();
		if (executionIds.length === 0) return result;

		const rows = await this.repo.find({
			where: { executionId: In(executionIds) },
			relations: ['tags'],
		});

		for (const row of rows) {
			result.set(row.executionId, {
				vote: row.vote ?? null,
				tags: (row.tags ?? []).map(({ id, name }) => ({ id, name })),
			});
		}

		return result;
	}

	/**
	 * Returns matching v2 execution IDs ordered newest-first (`executionId DESC`,
	 * which matches creation order for UUIDv7).
	 */
	async findExecutionIdsByFilter(filter: ExecutionAnnotationV2Filter): Promise<string[]> {
		const qb = this.repo
			.createQueryBuilder('annotation')
			.select('annotation.executionId', 'executionId');

		if (filter.workflowIds && filter.workflowIds !== 'all') {
			if (filter.workflowIds.length === 0) return [];
			qb.andWhere('annotation.workflowId IN (:...workflowIds)', {
				workflowIds: [...filter.workflowIds],
			});
		}

		if (filter.vote) {
			qb.andWhere('annotation.vote = :vote', { vote: filter.vote });
		}

		if (filter.beforeExecutionId) {
			qb.andWhere('annotation.executionId < :beforeExecutionId', {
				beforeExecutionId: filter.beforeExecutionId,
			});
		}

		if (filter.annotationTags?.length) {
			qb.innerJoin(
				AnnotationTagMappingV2,
				'tagMapping',
				'tagMapping.executionId = annotation.executionId',
			)
				.andWhere('tagMapping.tagId IN (:...tagIds)', { tagIds: filter.annotationTags })
				.groupBy('annotation.executionId')
				.having('COUNT(DISTINCT tagMapping.tagId) = :tagCount', {
					tagCount: new Set(filter.annotationTags).size,
				});
		}

		qb.orderBy('annotation.executionId', 'DESC');

		if (filter.limit !== undefined) {
			qb.limit(filter.limit);
		}

		const rows = await qb.getRawMany<{ executionId: string }>();
		return rows.map((row) => row.executionId);
	}

	async deleteByExecutionIds(executionIds: string[]): Promise<void> {
		if (executionIds.length === 0) return;
		await this.repo.delete({ executionId: In(executionIds) });
	}
}
