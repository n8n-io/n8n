import { MAX_EXECUTION_METADATA_FILTER_CONDITIONS } from '@n8n/constants';
import type { AnnotationTagEntity } from '@n8n/db';
import { AnnotationTagRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import type { ExecutionMetadataEntry, MetadataCondition } from '@n8n/engine';
import { BadRequestError, NotFoundError } from '@n8n/errors';
import type { AnnotationVote } from 'n8n-workflow';

import type { ExecutionIdV2 } from '@/executions/execution-id';
import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';

/**
 * The host metadata keys that hold the annotation of an engine v2 execution.
 * The data plane stores the tag id, and the control plane keeps the tag itself.
 */
export const ANNOTATION_METADATA_KEYS = { vote: 'vote', tag: 'tag' } as const;

/** The most executions that one data plane metadata read accepts. */
const MAX_METADATA_READ = 1_000;

type AnnotationTag = Pick<AnnotationTagEntity, 'id' | 'name' | 'createdAt' | 'updatedAt'>;

export interface EngineV2Annotation {
	vote: AnnotationVote | null;
	tags: AnnotationTag[];
}

const isAnnotationVote = (value: string): value is AnnotationVote =>
	value === 'up' || value === 'down';

/**
 * Reads and writes the annotations of engine v2 executions. The data plane
 * stores them as host metadata, next to the execution, and keeps an annotated
 * execution out of pruning. The control plane keeps the tags.
 *
 * The callers check that the user can see the execution.
 */
@Service()
export class EngineV2AnnotationService {
	constructor(
		private readonly dataPlane: EngineDataPlaneProxyService,
		private readonly tagRepository: AnnotationTagRepository,
	) {}

	/** The data plane list filter for an annotation filter, or `undefined` for none. */
	toMetadataConditions(filter: {
		annotationTags?: string[];
		vote?: AnnotationVote;
	}): MetadataCondition[] | undefined {
		const conditions: MetadataCondition[] = [...new Set(filter.annotationTags ?? [])].map(
			(tagId) => ({ scope: 'host', key: ANNOTATION_METADATA_KEYS.tag, value: tagId }),
		);
		if (filter.vote) {
			conditions.push({ scope: 'host', key: ANNOTATION_METADATA_KEYS.vote, value: filter.vote });
		}
		if (conditions.length > MAX_EXECUTION_METADATA_FILTER_CONDITIONS) {
			throw new BadRequestError(
				`Use at most ${MAX_EXECUTION_METADATA_FILTER_CONDITIONS} annotation filters, including the vote.`,
			);
		}
		return conditions.length > 0 ? conditions : undefined;
	}

	/** The annotations of the given executions. An execution with none is not in the map. */
	async findMany(ids: ExecutionIdV2[]): Promise<Map<string, EngineV2Annotation>> {
		const entries: ExecutionMetadataEntry[] = [];
		for (let start = 0; start < ids.length; start += MAX_METADATA_READ) {
			entries.push(
				...(await this.dataPlane.findHostMetadata(ids.slice(start, start + MAX_METADATA_READ))),
			);
		}
		return await this.toAnnotations(entries);
	}

	async findOne(id: ExecutionIdV2): Promise<EngineV2Annotation> {
		return (await this.findMany([id])).get(id) ?? { vote: null, tags: [] };
	}

	/**
	 * Sets the vote, the tags or both. A field that `update` leaves out keeps
	 * its value.
	 *
	 * @returns the annotation after the write, or `undefined` when the data
	 * plane holds no execution under that id.
	 * @throws {NotFoundError} when a tag does not exist.
	 */
	async update(
		id: ExecutionIdV2,
		update: { vote?: AnnotationVote | null; tags?: string[] },
	): Promise<EngineV2Annotation | undefined> {
		const values: Record<string, string[]> = {};
		if (update.vote !== undefined) {
			values[ANNOTATION_METADATA_KEYS.vote] = update.vote ? [update.vote] : [];
		}
		const tagIds = [...new Set(update.tags ?? [])];
		if (update.tags !== undefined) values[ANNOTATION_METADATA_KEYS.tag] = tagIds;

		const tags = await this.tagRepository.findManyById(tagIds);
		if (tags.length !== tagIds.length) throw new NotFoundError('Some tags not found');

		const entries = await this.dataPlane.replaceHostMetadata(id, values);
		if (!entries) return undefined;

		// A tag can be deleted while the data-plane request is in progress.
		// Remove late writes without holding a control-plane transaction across HTTP.
		const remainingTags = new Set(
			(await this.tagRepository.findManyById(tagIds)).map((tag) => tag.id),
		);
		for (const tagId of tagIds) {
			if (!remainingTags.has(tagId)) await this.removeTag(tagId);
		}

		return (await this.toAnnotations(entries)).get(id) ?? { vote: null, tags: [] };
	}

	/** Removes a tag from every engine v2 execution. */
	async removeTag(tagId: string): Promise<void> {
		await this.dataPlane.deleteHostMetadataValue(ANNOTATION_METADATA_KEYS.tag, tagId);
	}

	/** For each tag, the number of engine v2 executions that have it. */
	async countTagUsage(): Promise<Map<string, number>> {
		const counts = await this.dataPlane.countHostMetadataValues(ANNOTATION_METADATA_KEYS.tag);
		return new Map(counts.map(({ value, count }) => [value, count]));
	}

	/**
	 * Groups the entries by execution. Leaves out tag ids that the control
	 * plane no longer knows.
	 */
	private async toAnnotations(
		entries: ExecutionMetadataEntry[],
	): Promise<Map<string, EngineV2Annotation>> {
		const tagIds = [
			...new Set(entries.filter((e) => e.key === ANNOTATION_METADATA_KEYS.tag).map((e) => e.value)),
		];
		const tagsById = new Map(
			(await this.tagRepository.findManyById(tagIds)).map(({ id, name, createdAt, updatedAt }) => [
				id,
				{ id, name, createdAt, updatedAt },
			]),
		);

		const annotations = new Map<string, EngineV2Annotation>();
		for (const { executionId, key, value } of entries) {
			const annotation = annotations.get(executionId) ?? { vote: null, tags: [] };
			annotations.set(executionId, annotation);
			if (key === ANNOTATION_METADATA_KEYS.vote && isAnnotationVote(value)) {
				annotation.vote = value;
			} else if (key === ANNOTATION_METADATA_KEYS.tag) {
				const tag = tagsById.get(value);
				if (tag) annotation.tags.push(tag);
			}
		}
		return annotations;
	}
}
