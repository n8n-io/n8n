import type { EpisodicMemoryEntry } from '@n8n/agents';
import type {
	AgentMemoryEntriesPageDto,
	AgentMemoryEntryDto,
	AgentMemorySourceFacetsDto,
	ListAgentMemoryEntriesQueryDto,
} from '@n8n/api-types';
import { PersonRepository, type Person, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, NotFoundError } from '@n8n/errors';

import {
	AgentMemoryStorageFactory,
	type AgentMemoryStorage,
	type EpisodicMemorySourceWithMessageContext,
} from './integrations/memory-storage';
import type { MemoryEntrySourceFilter } from './repositories/agent-memory-entry.repository';
import { AgentRepository } from './repositories/agent.repository';
import { getAgentOrThrow } from './utils/get-agent-or-throw';
import { buildMemoryEntrySource, chatSourceOwner } from './utils/memory-entry-source';
import {
	buildMemorySourceFacetGroups,
	sourceMatchesFilter,
	toMemoryEntrySourceFilter,
} from './utils/memory-source-filter';

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

interface PageCursor {
	createdAt: Date;
	id: string;
}

function parseLimit(limit: string | undefined): number {
	const parsed = Number.parseInt(limit ?? '', 10);
	if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_PAGE_SIZE;
	return Math.min(parsed, MAX_PAGE_SIZE);
}

function encodeCursor(entry: Pick<EpisodicMemoryEntry, 'createdAt' | 'id'>): string {
	return `${entry.createdAt.toISOString()}|${entry.id}`;
}

function parseCursor(cursor: string | undefined): PageCursor | undefined {
	if (!cursor) return undefined;
	const [createdAt, id] = cursor.split('|');
	const date = new Date(createdAt);
	if (!id || Number.isNaN(date.getTime())) throw new BadRequestError('Invalid cursor');
	return { createdAt: date, id };
}

function groupByEntry(
	sources: EpisodicMemorySourceWithMessageContext[],
): Map<string, EpisodicMemorySourceWithMessageContext[]> {
	const grouped = new Map<string, EpisodicMemorySourceWithMessageContext[]>();
	for (const source of sources) {
		grouped.set(source.memoryEntryId, [...(grouped.get(source.memoryEntryId) ?? []), source]);
	}
	return grouped;
}

/** A user without a name has no label. The email is not shown to other users. */
function displayName(person: Pick<Person, 'firstName' | 'lastName'>): string | undefined {
	return [person.firstName, person.lastName].filter(Boolean).join(' ') || undefined;
}

@Service()
export class AgentMemoryEntriesService {
	constructor(
		private readonly agentRepository: AgentRepository,
		private readonly memoryStorageFactory: AgentMemoryStorageFactory,
		private readonly personRepository: PersonRepository,
	) {}

	async list(
		agentId: string,
		projectId: string,
		viewerId: string,
		query: ListAgentMemoryEntriesQueryDto,
		user?: User,
	): Promise<AgentMemoryEntriesPageDto> {
		const agent = await getAgentOrThrow(this.agentRepository, agentId, projectId);
		const storage = await this.memoryStorageFactory.resolveForProject({
			agentId,
			projectId,
			memoryConfig: agent.schema?.memory,
			user,
		});
		const filter = toMemoryEntrySourceFilter(query);
		const limit = parseLimit(query.limit);
		const { entries, total, hasMore } = await storage.listActiveEpisodicEntries({
			limit,
			cursor: parseCursor(query.cursor),
			filter,
		});
		const items = await this.toDtos(storage, entries, viewerId, filter);
		return {
			items,
			total,
			nextCursor: hasMore && entries.length > 0 ? encodeCursor(entries[entries.length - 1]) : null,
		};
	}

	async listSourceFacets(
		agentId: string,
		projectId: string,
		viewerId: string,
		user?: User,
	): Promise<AgentMemorySourceFacetsDto> {
		const agent = await getAgentOrThrow(this.agentRepository, agentId, projectId);
		const storage = await this.memoryStorageFactory.resolveForProject({
			agentId,
			projectId,
			memoryConfig: agent.schema?.memory,
			user,
		});
		const rows = await storage.getEpisodicSourceFacetRows();
		const userNames = await this.loadChatUserNames(rows);
		return { groups: buildMemorySourceFacetGroups(rows, userNames, viewerId) };
	}

	async delete(agentId: string, projectId: string, entryId: string, user?: User): Promise<void> {
		const agent = await getAgentOrThrow(this.agentRepository, agentId, projectId);
		const storage = await this.memoryStorageFactory.resolveForProject({
			agentId,
			projectId,
			memoryConfig: agent.schema?.memory,
			user,
		});
		const deleted = await storage.markEpisodicEntryDeleted(entryId);
		if (!deleted) throw new NotFoundError(`Memory entry "${entryId}" not found`);
	}

	/** Deletes a flagged fact: cancels a pending capture or deletes what it stored. */
	async deleteCapture(
		agentId: string,
		projectId: string,
		captureId: string,
		user?: User,
	): Promise<void> {
		const agent = await getAgentOrThrow(this.agentRepository, agentId, projectId);
		const storage = await this.memoryStorageFactory.resolveForProject({
			agentId,
			projectId,
			memoryConfig: agent.schema?.memory,
			user,
		});
		const deleted = await storage.deleteEpisodicCaptureCandidate(captureId);
		if (!deleted) throw new NotFoundError(`Memory capture "${captureId}" not found`);
	}

	private async toDtos(
		storage: AgentMemoryStorage,
		entries: EpisodicMemoryEntry[],
		viewerId: string,
		filter: MemoryEntrySourceFilter,
	): Promise<AgentMemoryEntryDto[]> {
		const sources = await storage.getEntrySourcesWithMessageContext(entries.map(({ id }) => id));
		const sourcesByEntry = groupByEntry(sources);
		const userNames = await this.loadChatUserNames(entries);
		return entries.map((entry) => {
			const entrySources = sourcesByEntry.get(entry.id) ?? [];
			// Sources come oldest first. Show the newest one that fits the filter.
			const shownSource =
				entrySources.filter((source) => sourceMatchesFilter(source, filter)).at(-1) ??
				entrySources.at(-1) ??
				{};
			return {
				id: entry.id,
				content: entry.content,
				createdAt: entry.createdAt.toISOString(),
				source: buildMemoryEntrySource(entry.resourceId, shownSource, userNames, viewerId),
				otherSourceCount: this.countOtherSources(entrySources),
			};
		});
	}

	/** Sources come oldest first, so the last one is the newest. */
	private countOtherSources(sources: EpisodicMemorySourceWithMessageContext[]): number {
		const threads = new Set(sources.map(({ threadId }) => threadId));
		return Math.max(threads.size - 1, 0);
	}

	private async loadChatUserNames(
		entries: Array<Pick<EpisodicMemoryEntry, 'resourceId'>>,
	): Promise<Map<string, string>> {
		const userIds = new Set(
			entries.flatMap(({ resourceId }) => chatSourceOwner(resourceId)?.userId ?? []),
		);
		if (userIds.size === 0) return new Map();
		// A service account has no name, so its sources show no label.
		const people = await this.personRepository.findManyByIds([...userIds]);
		return new Map(
			people.flatMap((person) => {
				const name = displayName(person);
				return name ? [[person.id, name] as const] : [];
			}),
		);
	}
}
