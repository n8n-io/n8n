import type { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { mock } from 'vitest-mock-extended';

import type { KnowledgeRetrievalService } from '@/modules/knowledge/retrieval/knowledge-retrieval.service';

import type { Agent, ProjectScoped } from '../entities/agent.entity';
import type { AgentRuntimeCacheService } from '../agent-runtime-cache.service';
import { AgentKnowledgeChangeListener } from '../knowledge-change.listener';
import type { AgentRepository } from '../repositories/agent.repository';

type AgentProject = ProjectScoped<Pick<Agent, 'id' | 'projectId'>>;

const agents: AgentProject[] = [
	{ id: 'agent-1', projectId: 'project-1' },
	{ id: 'agent-2', projectId: 'project-2' },
];

function makeListener() {
	const agentRepository = mock<AgentRepository>();
	const runtimeCacheService = mock<AgentRuntimeCacheService>();
	const knowledgeRetrievalService = mock<KnowledgeRetrievalService>();
	const eventService = new EventService();
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);

	const listener = new AgentKnowledgeChangeListener(
		eventService,
		agentRepository,
		runtimeCacheService,
		knowledgeRetrievalService,
		logger,
	);
	listener.init();

	return {
		changeSwitch: (enabled: boolean, agentIds: string[]) =>
			eventService.emit('knowledge-collections-switch-changed', { enabled, agentIds }),
		removeCollection: (agentIds: string[], reason: 'deleted' | 'moved' = 'deleted') =>
			eventService.emit('knowledge-collection-removed-from-agents', {
				collectionId: 'collection-1',
				agentIds,
				reason,
			}),
		agentRepository,
		runtimeCacheService,
		knowledgeRetrievalService,
		logger,
	};
}

describe('AgentKnowledgeChangeListener', () => {
	describe('on knowledge-collection-removed-from-agents', () => {
		it('clears the runtimes of every agent, then checks the sandbox of each agent that still exists, one after another', async () => {
			const { removeCollection, agentRepository, runtimeCacheService, knowledgeRetrievalService } =
				makeListener();
			agentRepository.findProjectIdsByIds.mockResolvedValue(agents);
			const calls: string[] = [];
			runtimeCacheService.clearRuntimes.mockImplementation((agentId) => {
				calls.push(`clear:${agentId}`);
			});
			knowledgeRetrievalService.destroySandboxWithoutFiles.mockImplementation(
				async ({ agentId }) => {
					calls.push(`sandbox:${agentId}:start`);
					await new Promise((resolve) => setImmediate(resolve));
					calls.push(`sandbox:${agentId}:done`);
				},
			);

			removeCollection(['agent-1', 'agent-2', 'agent-gone']);

			expect(agentRepository.findProjectIdsByIds).toHaveBeenCalledWith([
				'agent-1',
				'agent-2',
				'agent-gone',
			]);
			await vi.waitFor(() =>
				expect(knowledgeRetrievalService.destroySandboxWithoutFiles).toHaveBeenCalledTimes(2),
			);
			expect(knowledgeRetrievalService.destroySandboxWithoutFiles).toHaveBeenCalledWith({
				kind: 'agent',
				projectId: 'project-1',
				agentId: 'agent-1',
			});
			expect(knowledgeRetrievalService.destroySandboxWithoutFiles).toHaveBeenCalledWith({
				kind: 'agent',
				projectId: 'project-2',
				agentId: 'agent-2',
			});
			await vi.waitFor(() =>
				expect(calls).toEqual([
					'clear:agent-1',
					'clear:agent-2',
					'clear:agent-gone',
					'sandbox:agent-1:start',
					'sandbox:agent-1:done',
					'sandbox:agent-2:start',
					'sandbox:agent-2:done',
				]),
			);
		});

		it('returns before the sandbox checks run, so a collection on many agents does not hold the request', async () => {
			const { removeCollection, agentRepository, runtimeCacheService, knowledgeRetrievalService } =
				makeListener();
			let releaseLookup: (found: AgentProject[]) => void = () => {};
			agentRepository.findProjectIdsByIds.mockReturnValue(
				new Promise((resolve) => {
					releaseLookup = resolve;
				}),
			);

			removeCollection(['agent-1']);

			expect(runtimeCacheService.clearRuntimes).toHaveBeenCalledExactlyOnceWith('agent-1');
			expect(knowledgeRetrievalService.destroySandboxWithoutFiles).not.toHaveBeenCalled();

			releaseLookup(agents.slice(0, 1));

			await vi.waitFor(() =>
				expect(knowledgeRetrievalService.destroySandboxWithoutFiles).toHaveBeenCalledWith({
					kind: 'agent',
					projectId: 'project-1',
					agentId: 'agent-1',
				}),
			);
		});

		it('logs a failed sandbox check and still checks the agents after it, with the runtimes already cleared', async () => {
			const {
				removeCollection,
				agentRepository,
				runtimeCacheService,
				knowledgeRetrievalService,
				logger,
			} = makeListener();
			agentRepository.findProjectIdsByIds.mockResolvedValue(agents);
			knowledgeRetrievalService.destroySandboxWithoutFiles.mockImplementation(
				async ({ agentId }) => {
					if (agentId === 'agent-1') throw new Error('database is locked');
				},
			);

			removeCollection(['agent-1', 'agent-2']);

			expect(runtimeCacheService.clearRuntimes).toHaveBeenCalledTimes(2);
			await vi.waitFor(() =>
				expect(knowledgeRetrievalService.destroySandboxWithoutFiles).toHaveBeenCalledWith({
					kind: 'agent',
					projectId: 'project-2',
					agentId: 'agent-2',
				}),
			);
			expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
				'Failed to check the knowledge sandbox of a refreshed agent',
				{
					agentId: 'agent-1',
					projectId: 'project-1',
					collectionId: 'collection-1',
					reason: 'deleted',
					error: 'database is locked',
				},
			);
		});

		it('logs a failed agent lookup, with the runtimes already cleared', async () => {
			const {
				removeCollection,
				agentRepository,
				runtimeCacheService,
				knowledgeRetrievalService,
				logger,
			} = makeListener();
			agentRepository.findProjectIdsByIds.mockRejectedValue(new Error('connection lost'));

			removeCollection(['agent-1'], 'moved');

			expect(runtimeCacheService.clearRuntimes).toHaveBeenCalledExactlyOnceWith('agent-1');
			await vi.waitFor(() =>
				expect(logger.warn).toHaveBeenCalledWith(
					'Failed to load the projects of refreshed agents',
					{
						agentIds: ['agent-1'],
						collectionId: 'collection-1',
						reason: 'moved',
						error: 'connection lost',
					},
				),
			);
			expect(knowledgeRetrievalService.destroySandboxWithoutFiles).not.toHaveBeenCalled();
		});
	});

	describe('on knowledge-collections-switch-changed', () => {
		it.each([true, false])(
			'clears the runtimes of the agents that use a collection when the switch is %s',
			(enabled) => {
				const { changeSwitch, runtimeCacheService } = makeListener();

				changeSwitch(enabled, ['agent-1', 'agent-2']);

				expect(runtimeCacheService.clearRuntimes).toHaveBeenCalledTimes(2);
				expect(runtimeCacheService.clearRuntimes).toHaveBeenCalledWith('agent-1');
				expect(runtimeCacheService.clearRuntimes).toHaveBeenCalledWith('agent-2');
			},
		);
	});
});
