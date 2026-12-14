import type { EpisodicMemoryEntry } from '@n8n/agents';
import type { Person, PersonRepository } from '@n8n/db';
import { BadRequestError, NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { AgentMemoryEntriesService } from '../agent-memory-entries.service';
import type { AgentMemoryStorage, AgentMemoryStorageFactory } from '../integrations/memory-storage';
import type { AgentRepository } from '../repositories/agent.repository';

function makeEntry(id: string, resourceId: string, createdAt: string): EpisodicMemoryEntry {
	return { id, resourceId, content: `fact ${id}`, createdAt: new Date(createdAt) } as never;
}

function makeService() {
	const agentRepository = mock<AgentRepository>();
	agentRepository.findByIdAndProjectId.mockResolvedValue({ id: 'agent-1' } as never);
	const memory = mock<AgentMemoryStorage>();
	const memoryStorageFactory = mock<AgentMemoryStorageFactory>();
	memoryStorageFactory.resolveForProject.mockResolvedValue(memory);
	const personRepository = mock<PersonRepository>();
	const service = new AgentMemoryEntriesService(
		agentRepository,
		memoryStorageFactory,
		personRepository,
	);
	return { service, agentRepository, memoryStorageFactory, memory, personRepository };
}

describe('AgentMemoryEntriesService', () => {
	describe('list', () => {
		it('maps entries with their newest source and a next cursor', async () => {
			const { service, memory } = makeService();
			memory.listActiveEpisodicEntries.mockResolvedValue({
				entries: [makeEntry('e2', 'integration:slack:U1', '2026-10-02T10:00:00.000Z')],
				total: 14,
				hasMore: true,
			});
			memory.getEntrySourcesWithMessageContext.mockResolvedValue([
				{ memoryEntryId: 'e2', threadId: 't1', author: { id: 'U0', name: 'Old' } },
				{
					memoryEntryId: 'e2',
					threadId: 't2',
					author: { id: 'U1', name: 'Sin' },
					origin: {
						source: 'slack',
						integration: {
							type: 'slack',
							workspaceId: 'W1',
							conversationKind: 'channel',
							channelId: 'C1',
							channelName: 'finance-ops',
						},
					},
				},
			] as never);

			const page = await service.list('agent-1', 'project-1', 'viewer-1', { limit: '1' });

			expect(memory.listActiveEpisodicEntries).toHaveBeenCalledWith({
				limit: 1,
				cursor: undefined,
				filter: {},
			});
			expect(page.total).toBe(14);
			expect(page.nextCursor).toBe('2026-10-02T10:00:00.000Z|e2');
			expect(page.items).toEqual([
				{
					id: 'e2',
					content: 'fact e2',
					createdAt: '2026-10-02T10:00:00.000Z',
					source: { kind: 'slack', userName: 'Sin', place: '#finance-ops' },
					otherSourceCount: 1,
				},
			]);
		});

		it('marks the viewer on their own n8n chat memories', async () => {
			const { service, memory, personRepository } = makeService();
			memory.listActiveEpisodicEntries.mockResolvedValue({
				entries: [makeEntry('e1', 'system-chat:viewer-1', '2026-10-01T10:00:00.000Z')],
				total: 1,
				hasMore: false,
			});
			memory.getEntrySourcesWithMessageContext.mockResolvedValue([]);
			personRepository.findManyByIds.mockResolvedValue([
				{ id: 'viewer-1', firstName: 'Robin', lastName: 'B', email: 'r@example.com' } as Person,
			]);

			const page = await service.list('agent-1', 'project-1', 'viewer-1', {});

			expect(page.nextCursor).toBeNull();
			expect(page.items[0].source).toEqual({ kind: 'build', userName: 'Robin B', isViewer: true });
		});

		it('shows no name for a chat owner without a first or last name', async () => {
			const { service, memory, personRepository } = makeService();
			memory.listActiveEpisodicEntries.mockResolvedValue({
				entries: [makeEntry('e1', 'n8n-chat-production:other', '2026-10-01T10:00:00.000Z')],
				total: 1,
				hasMore: false,
			});
			memory.getEntrySourcesWithMessageContext.mockResolvedValue([]);
			personRepository.findManyByIds.mockResolvedValue([
				{ id: 'other', email: 'private@example.com' } as Person,
			]);

			const page = await service.list('agent-1', 'project-1', 'viewer-1', {});

			expect(page.items[0].source).toEqual({ kind: 'n8n-chat' });
		});

		it('shows no name for a chat owner who is a service account', async () => {
			const { service, memory, personRepository } = makeService();
			memory.listActiveEpisodicEntries.mockResolvedValue({
				entries: [makeEntry('e1', 'n8n-chat-production:service-1', '2026-10-01T10:00:00.000Z')],
				total: 1,
				hasMore: false,
			});
			memory.getEntrySourcesWithMessageContext.mockResolvedValue([]);
			personRepository.findManyByIds.mockResolvedValue([]);

			const page = await service.list('agent-1', 'project-1', 'viewer-1', {});

			expect(page.items[0].source).toEqual({ kind: 'n8n-chat' });
		});

		it('rejects a malformed cursor', async () => {
			const { service } = makeService();

			await expect(
				service.list('agent-1', 'project-1', 'viewer-1', { cursor: 'nonsense' }),
			).rejects.toThrow(BadRequestError);
		});

		it('passes the cursor to the storage backend', async () => {
			const { service, memory } = makeService();
			memory.listActiveEpisodicEntries.mockResolvedValue({
				entries: [],
				total: 0,
				hasMore: false,
			});
			memory.getEntrySourcesWithMessageContext.mockResolvedValue([]);

			await service.list('agent-1', 'project-1', 'viewer-1', {
				cursor: '2026-10-02T10:00:00.000Z|e2',
			});

			expect(memory.listActiveEpisodicEntries).toHaveBeenCalledWith({
				limit: 25,
				cursor: { createdAt: new Date('2026-10-02T10:00:00.000Z'), id: 'e2' },
				filter: {},
			});
		});

		it('shows the newest source that matches the filter', async () => {
			const { service, memory } = makeService();
			memory.listActiveEpisodicEntries.mockResolvedValue({
				entries: [makeEntry('e1', 'slack:agent-1:W1:channel:C1', '2026-10-01T10:00:00.000Z')],
				total: 1,
				hasMore: false,
			});
			const slackSource = (threadId: string, channelId: string, channelName: string) => ({
				memoryEntryId: 'e1',
				threadId,
				author: { id: 'U1', name: 'Sin' },
				origin: {
					source: 'slack',
					integration: {
						type: 'slack',
						workspaceId: 'W1',
						conversationKind: 'channel',
						channelId,
						channelName,
					},
				},
			});
			memory.getEntrySourcesWithMessageContext.mockResolvedValue([
				slackSource('t1', 'C1', 'general'),
				slackSource('t2', 'C2', 'random'),
			] as never);

			const page = await service.list('agent-1', 'project-1', 'viewer-1', {
				source: 'slack',
				sourceFacet: 'channel',
				sourceFacetId: 'C1',
			});

			expect(page.items[0].source).toMatchObject({ place: '#general' });
		});

		it('passes the source filter to the storage backend', async () => {
			const { service, memory } = makeService();
			memory.listActiveEpisodicEntries.mockResolvedValue({
				entries: [],
				total: 0,
				hasMore: false,
			});
			memory.getEntrySourcesWithMessageContext.mockResolvedValue([]);

			await service.list('agent-1', 'project-1', 'viewer-1', {
				source: 'slack',
				sourceFacet: 'channel',
				sourceFacetId: 'C1',
			});

			const filter = {
				sourceMessage: { integrationType: 'slack', field: 'channelId', value: 'C1' },
			};
			expect(memory.listActiveEpisodicEntries).toHaveBeenCalledWith({
				limit: 25,
				cursor: undefined,
				filter,
			});
		});
	});

	describe('delete', () => {
		it('marks the entry as deleted', async () => {
			const { service, memory } = makeService();
			memory.markEpisodicEntryDeleted.mockResolvedValue(true);

			await service.delete('agent-1', 'project-1', 'e1');

			expect(memory.markEpisodicEntryDeleted).toHaveBeenCalledWith('e1');
		});

		it('throws when the entry is not an active entry of the agent', async () => {
			const { service, memory } = makeService();
			memory.markEpisodicEntryDeleted.mockResolvedValue(false);

			await expect(service.delete('agent-1', 'project-1', 'e1')).rejects.toThrow(NotFoundError);
		});

		it('throws when the agent is not in the project', async () => {
			const { service, agentRepository, memory } = makeService();
			agentRepository.findByIdAndProjectId.mockResolvedValue(null);

			await expect(service.delete('agent-1', 'project-1', 'e1')).rejects.toThrow(NotFoundError);
			expect(memory.markEpisodicEntryDeleted).not.toHaveBeenCalled();
		});
	});

	describe('deleteCapture', () => {
		it('deletes the capture', async () => {
			const { service, memory } = makeService();
			memory.deleteEpisodicCaptureCandidate.mockResolvedValue(true);

			await service.deleteCapture('agent-1', 'project-1', 'c1');

			expect(memory.deleteEpisodicCaptureCandidate).toHaveBeenCalledWith('c1');
		});

		it('throws when the capture is not found', async () => {
			const { service, memory } = makeService();
			memory.deleteEpisodicCaptureCandidate.mockResolvedValue(false);

			await expect(service.deleteCapture('agent-1', 'project-1', 'c1')).rejects.toThrow(
				NotFoundError,
			);
		});
	});
});
