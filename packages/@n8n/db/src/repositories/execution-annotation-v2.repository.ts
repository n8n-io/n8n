import { Service } from '@n8n/di';
import { DataSource, In, Repository } from '@n8n/typeorm';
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

@Service()
export class ExecutionAnnotationV2Repository extends Repository<ExecutionAnnotationV2> {
	constructor(dataSource: DataSource) {
		super(ExecutionAnnotationV2, dataSource.manager);
	}

	async upsertWithTags(
		executionId: string,
		workflowId: string,
		updateData: { vote?: AnnotationVote | null; note?: string | null; tags?: string[] },
	): Promise<void> {
		await this.manager.transaction(async (tx) => {
			const existing = await tx.findOne(ExecutionAnnotationV2, {
				where: { executionId },
			});

			if (!existing) {
				await tx.insert(ExecutionAnnotationV2, {
					executionId,
					workflowId,
					vote: updateData.vote ?? null,
					note: updateData.note ?? null,
				});
			} else if (updateData.vote !== undefined || updateData.note !== undefined) {
				await tx.update(
					ExecutionAnnotationV2,
					{ executionId },
					{
						...(updateData.vote !== undefined ? { vote: updateData.vote } : {}),
						...(updateData.note !== undefined ? { note: updateData.note } : {}),
					},
				);
			}

			if (updateData.tags !== undefined) {
				await tx.delete(AnnotationTagMappingV2, { executionId });
				if (updateData.tags.length > 0) {
					await tx.insert(
						AnnotationTagMappingV2,
						updateData.tags.map((tagId) => ({ executionId, tagId })),
					);
				}
			}
		});
	}

	async findWithTags(executionId: string): Promise<ExecutionAnnotationV2 | null> {
		return await this.findOne({
			where: { executionId },
			relations: ['tags'],
		});
	}

	async findByExecutionIds(
		executionIds: string[],
	): Promise<Map<string, SerializedExecutionAnnotationV2>> {
		const result = new Map<string, SerializedExecutionAnnotationV2>();
		if (executionIds.length === 0) return result;

		const rows = await this.find({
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
		const qb = this.createQueryBuilder('annotation').select(
			'annotation.executionId',
			'executionId',
		);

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
		await this.delete({ executionId: In(executionIds) });
	}
}
